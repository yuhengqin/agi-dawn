// Body processing is independent of automatic collection and never invokes a model.
import type { AdminJobResult, AdminRuns, BeforeJson, RetryScope } from "@agidawn/contracts/admin";
import { audit, Conflict } from "../audit.ts";
import type { PgBoss } from "pg-boss";
import { sql, type Db, type Tx } from "../db.ts";
import { extractArticleBody, pageFetchable, usableJinaBody } from "../content/extract.ts";
import { publishArticle, publishArticleTx } from "../publication/publish.ts";
import { BudgetExceededError, failureKind } from "../providers/receipts.ts";
import { enqueue, QUEUES, shutdownSignal, work } from "./queue.ts";

const MAX_EXTRACT_FAILURES = 3;

export async function queueProcessing(articleId: string, opts: {refresh?:boolean; db?: Db } = {}): Promise<string | null> {
  if(!opts.db)return sql.begin(tx=>queueProcessing(articleId,{...opts,db:tx}));
  return (await requestProcessing(articleId,{...opts,db:opts.db})).jobId;
}

export async function requestProcessing(articleId: string, opts: {refresh?:boolean; db: Db }): Promise<AdminJobResult> {
  const db = opts.db;
  if(opts.refresh)await db`UPDATE articles SET body_refresh_requested_at=clock_timestamp(),processing_attempts=0,processing_error=NULL,processing_retry_at=NULL WHERE id=${articleId} AND deleted_at IS NULL`;
  await publishArticleTx(db as Tx, articleId);
  return submitPublished(db, articleId);
}

/** Use only inside the transaction that already published this material. */
export async function queuePublished(db: Db, articleId: string): Promise<string | null> {
  return (await submitPublished(db,articleId)).jobId;
}

async function submitPublished(db: Db, articleId: string): Promise<AdminJobResult> {
  const [a] = await db<{ body_status: string; participation_mode: string; kind: string; url: string;body_refresh_requested_at:Date|null;x_post:{tweetId?:string}|null }[]>`
    SELECT a.body_status,a.body_refresh_requested_at,a.x_post, s.participation_mode, s.kind, a.url FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ${articleId} AND a.deleted_at IS NULL`;
  if (!a) return {jobId:null,status:"skipped"};
  if (a.body_status === "ok"&&!a.body_refresh_requested_at || a.participation_mode !== "editorial" || !pageFetchable(a.url, a.kind)&&!a.x_post?.tweetId) {
    await db`UPDATE articles SET processing_state = 'skipped', processing_queued_at = NULL, processing_retry_at = NULL WHERE id = ${articleId}`;
    return {jobId:null,status:"skipped"};
  }
  const jobId=await enqueue(QUEUES.extractBody, { articleId }, { singletonKey: articleId }, db);
  await db`UPDATE articles SET processing_state = 'new', processing_queued_at = ${jobId?new Date():null} WHERE id = ${articleId}`;
  return jobId ? {jobId,status:"queued"} : {jobId:null,status:"existing"};
}

export async function processArticle(articleId: string): Promise<{ state: string; retryAt?: Date }> {
  const [input] = await sql<{ revision: number; body_status: string; participation_mode: string;refreshToken:string|null }[]>`
    SELECT a.revision, a.body_status,extract(epoch FROM a.body_refresh_requested_at)::text AS "refreshToken", s.participation_mode FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ${articleId} AND a.deleted_at IS NULL`;
  if (!input) return { state: "missing" };
  if (input.participation_mode !== "editorial") return { state: "skipped" };
  try {
    const state = input.body_status === "ok"&&!input.refreshToken ? "ok" : await extractArticleBody(articleId,{force:!!input.refreshToken, expected:input});
    if (state === "unconfirmed") throw new Error("全文暂未取得可靠正文");
    if (state === "skipped") { await queueProcessing(articleId); return { state: "stale" }; }
    await sql`UPDATE articles SET processing_state = 'skipped', processing_attempts = 0, processing_error = NULL,
      processing_retry_at = NULL, processing_queued_at = NULL,body_refresh_requested_at=NULL WHERE id = ${articleId} AND deleted_at IS NULL AND body_status = 'ok'
        AND extract(epoch FROM body_refresh_requested_at)::text IS NOT DISTINCT FROM ${input.refreshToken}`;
    await publishArticle(articleId);
    return { state: "ready" };
  } catch (error) {
    if (shutdownSignal.signal.aborted) throw error;
    const message = String(error instanceof Error ? error.message : error).slice(0, 500);
    const [a] = await sql<{ processing_attempts: number }[]>`SELECT processing_attempts FROM articles WHERE id = ${articleId} AND deleted_at IS NULL AND revision = ${input.revision}`;
    if (!a) return { state: "stale" };
    const kind = failureKind(error);
    const waiting = kind === "budget" || kind === "busy" || kind === "unknown";
    const attempts = a.processing_attempts + (waiting ? 0 : 1);
    const failed = !waiting && (attempts >= MAX_EXTRACT_FAILURES || kind === "refused");
    const retryAt = failed ? null : new Date(Date.now() + (error instanceof BudgetExceededError ? error.retryAfterSeconds * 1000 : 600_000));
    await sql`UPDATE articles SET processing_state = ${failed ? "failed" : "new"}, processing_attempts = ${attempts},
      processing_error = ${message}, processing_retry_at = ${retryAt}, processing_queued_at = NULL
      WHERE id = ${articleId} AND deleted_at IS NULL AND revision = ${input.revision} AND extract(epoch FROM body_refresh_requested_at)::text IS NOT DISTINCT FROM ${input.refreshToken}`;
    await publishArticle(articleId);
    return retryAt ? { state: "retrying", retryAt } : { state: "failed" };
  }
}

export async function registerContentJobs(boss: PgBoss) { await registerExtractionJobs(boss); }
export async function registerExtractionJobs(boss: PgBoss) {
  await work(boss, QUEUES.extractBody, { localConcurrency: 4, pollingIntervalSeconds: 2 }, ({ articleId }) => processArticle(articleId));
}

export async function sweepUnprocessed(): Promise<{ enqueued: number }> {
  const rows = await sql<{ id: string }[]>`SELECT id FROM articles WHERE deleted_at IS NULL AND processing_state = 'new'
    AND created_at < now() - interval '3 minutes' AND (processing_retry_at IS NULL OR processing_retry_at <= now())
    AND (processing_queued_at IS NULL OR processing_queued_at < now() - interval '30 minutes')
    ORDER BY discovered_at DESC LIMIT 500`;
  let enqueued = 0;
  for (const { id } of rows) if (await queueProcessing(id)) enqueued++;
  return { enqueued };
}

export async function resumeAfterRelease(receipt: { purpose: string; subject: string | null }, db: Db): Promise<boolean> {
  const id = ["body_fallback", "x_article", "collection_detail"].includes(receipt.purpose) ? /^article:([^@:#]+)/.exec(receipt.subject ?? "")?.[1] : undefined;
  if (!id) return false;
  const [a] = await db`UPDATE articles SET processing_state = 'new', processing_attempts = 0, processing_error = NULL,
    processing_retry_at = NULL WHERE id = ${id} AND deleted_at IS NULL AND processing_state = 'failed' RETURNING id`;
  return !!a && !!(await queueProcessing(id, { db }));
}

// Bind the confirmation to the article versions, including replacements with identical counts.
// The overview only returns fingerprints. The command also needs the row identities for its update.
function failures(withIds: boolean) {
  return sql`
    SELECT regexp_replace(left(coalesce(processing_error, '(no message)'), 120), '[0-9a-f]{8,}|[0-9]{4,}', '…', 'g') AS error,
      count(*)::int AS n, max(discovered_at) AS last,
      (array_agg(id ORDER BY discovered_at DESC, id))[1] AS example,
      encode(sha256(convert_to(jsonb_agg(jsonb_build_array(id,xmin::text) ORDER BY id)::text,'UTF8')), 'hex') AS version
      ${withIds ? sql`, array_agg(id ORDER BY id) AS ids, array_agg(xmin::text ORDER BY id) AS revisions` : sql``}
    FROM articles WHERE deleted_at IS NULL AND processing_state='failed' AND discovered_at > now() - interval '30 days' AND discovered_at <= now()
    GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 20`;
}

export async function failureGroups() {
  return sql<BeforeJson<AdminRuns["errors"]>>`${failures(false)}`;
}

export async function requeueFailed(group: string | null, command?: { groups: RetryScope["groups"]; actor: string; reason: string }) {
  return sql.begin(async tx => {
    const selected = await tx<Array<RetryScope["groups"][number] & {ids:string[]; revisions:string[]}>>`
      SELECT * FROM (${failures(true)}) visible WHERE (${group}::text IS NULL OR error=${group}) ORDER BY n DESC, error`;
    const changed = () => new Conflict("失败列表已变化，请刷新后重新确认范围。");
    if (command && (selected.length !== command.groups.length || selected.some(({error,n,version}, index) => {
      const expected = command.groups[index]!;
      return error !== expected.error || n !== expected.n || version !== expected.version;
    }))) throw changed();
    const ids = selected.flatMap(row => row.ids);
    const revisions = selected.flatMap(row => row.revisions);
    const rows = await tx`UPDATE articles a SET processing_state='new', processing_attempts=0,
      processing_retry_at=NULL, processing_queued_at=NULL, processing_error=NULL
      FROM unnest(${tx.array(ids)}::text[], ${tx.array(revisions)}::text[]) AS target(id, revision)
      WHERE a.id=target.id AND a.xmin::text=target.revision AND a.processing_state='failed'`;
    if (rows.count !== ids.length) throw changed();

    // A failed job may never have read its paid answer. Inspect the matching task or the daily
    // receipt it would adopt. Stream the bodies while we still own the updated article rows.
    const refresh: string[] = [];
    await tx<{id:string; url:string; response:unknown}[]>`
      SELECT a.id, a.url, answer.response FROM articles a JOIN LATERAL (
        SELECT r.status, r.response FROM receipts r
        WHERE r.subject='article:'||a.id AND r.service='jina' AND r.purpose='body_fallback'
          AND r.request->>'url'=a.url AND (
            (r.request->'task'->>'revision'=a.revision::text
              AND r.request->'task'->>'refresh' IS NOT DISTINCT FROM extract(epoch FROM a.body_refresh_requested_at)::text)
            OR (NOT (r.request ? 'task') AND (r.status IN ('pending','unknown')
              OR a.body_refresh_requested_at IS NULL OR r.created_at >= a.body_refresh_requested_at))
          )
        ORDER BY (r.request ? 'task') DESC, (r.status IN ('pending','unknown')) DESC, r.id DESC LIMIT 1
      ) answer ON answer.status='received' WHERE a.id=ANY(${tx.array(ids)}::text[])
    `.cursor(8, batch => {
      for (const row of batch) if (!usableJinaBody(row.response, row.url)) refresh.push(row.id);
    });
    if (refresh.length) await tx`UPDATE articles SET body_refresh_requested_at=clock_timestamp()
      WHERE id=ANY(${tx.array(refresh)}::text[])`;
    // The usual sweep picks up the remaining rows, including any already active singleton.
    let queued = 0;
    for (const id of ids.slice(0, 500)) if (await queueProcessing(id, { db: tx })) queued++;
    const result = { requeued: ids.length, queued };
    if (command) await audit(command.actor, "processing.requeue", group === null ? "failure:all" : "failure:" + group.slice(0, 80),
      command.reason, { days: 30, groups: command.groups.map(({error,n}) => ({error,n})) }, result, { db: tx });
    return result;
  });
}
