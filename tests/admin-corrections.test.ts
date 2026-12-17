import { createHmac } from "node:crypto";
import { config } from "@agidawn/backend/config";
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sql, closeDb } from "@agidawn/backend/db";
import { fetchNow, createSource, updateSource } from "@agidawn/backend/admin/sources";
import { updateBudget } from "@agidawn/backend/admin/settings";
import { rerun, searchContent } from "@agidawn/backend/admin/content";
import { overrideFields, setSeoIndexed, setVisibility } from "@agidawn/backend/operations/editorial";
import { upsertMaterial } from "@agidawn/backend/content/materials";
import { publishArticle } from "@agidawn/backend/publication/publish";
import { getBoss, stopBoss } from "@agidawn/backend/jobs/queue";
import { sha256 } from "@agidawn/backend/lib/ids";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
const sourceId = `admin-${T}`;
await sql`INSERT INTO sources (id, name, kind, tier) VALUES (${sourceId}, 'Admin review', 'rss', 'T1')`;
const app = await buildApp();
after(async () => { await app.close(); await stopBoss(); await closeDb(); });

async function article() {
  return (await upsertMaterial({ sourceId, url: `https://example.com/${tag()}`, title: "审查材料", bodyText: "正文", bodyStatus: "ok", via: "fetch", publishedAt: new Date() })).articleId;
}

test("diagnostics find a correction, normalized identity, original title and exceptional states",async()=>{
  const id=await article();
  await publishArticle(id);
  await overrideFields(id,{fields:{title:"校订_100%标题"},version:0,reason:"核对"},"test");
  const [articleRow]=await sql`SELECT url FROM articles WHERE id=${id}`;
  for(const q of ["校订_100%","审查材料",articleRow!.url+"?utm_source=diagnostic#part"]) {
    assert.ok((await searchContent(q)).some(r=>r.id===id&&r.title==="校订_100%标题"));
  }
  await sql`UPDATE articles SET processing_state='failed' WHERE id=${id}`;
  assert.ok((await searchContent("", "failed")).some(r=>r.id===id));
  assert.equal((await searchContent("其他标题", "failed")).length,0);
  await setVisibility(id,{visibility:"withdrawn",version:1,reason:"撤下"},"test");
  assert.ok((await searchContent("", "withdrawn")).some(r=>r.id===id));
});

test("concurrent source intake creates one source for the same feed", async () => {
  const blocker = await sql.reserve();
  await blocker`BEGIN`;
  await blocker`LOCK TABLE sources IN SHARE MODE`;
  const pending = Promise.all(Array.from({ length: 4 }, (_, i) => createSource({
    id: `intake-${T}-${i}`, name: "Same feed", kind: "rss", config: { feedUrl: `https://example.com/feed-${T}` },
  }, "test")));
  try {
    // Hold inserts until all four requests have reached a lock: reproduce simultaneous clicks,
    // independently of how quickly the database happens to execute their duplicate checks.
    for (let i = 0; ; i++) {
      const [waiting] = await sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (waiting!.n === 4) break;
      assert.ok(i < 200, "all concurrent requests reached the database");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  } finally {
    await blocker`ROLLBACK`;
    blocker.release();
  }
  const results = await pending;
  assert.equal(results.filter((r) => r.created).length, 1);
  const created = results.find((r) => r.created)!;
  assert.ok(created.created);
  for (const result of results) if (!result.created) assert.equal(result.duplicate.id, created.source.id);
});

test("a source transaction rolled back at commit leaves no successful audit entry", async () => {
  await sql.unsafe(`CREATE FUNCTION refuse_admin_source_commit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.name = 'refuse-admin-commit' THEN RAISE EXCEPTION 'refused at commit'; END IF; RETURN NEW; END $$`);
  await sql.unsafe(`CREATE CONSTRAINT TRIGGER refuse_admin_source_commit AFTER UPDATE ON sources
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refuse_admin_source_commit()`);
  try {
    const [before] = await sql`SELECT updated_at FROM sources WHERE id = ${sourceId}`;
    await assert.rejects(updateSource(sourceId, { patch: { name: "refuse-admin-commit" }, version: (before!.updated_at as Date).toISOString() }, "test-rollback"), /refused at commit/);
    const rows = await sql`SELECT 1 FROM audit_log WHERE actor = 'test-rollback'`;
    assert.equal(rows.length, 0);
  } finally {
    await sql.unsafe("DROP TRIGGER refuse_admin_source_commit ON sources; DROP FUNCTION refuse_admin_source_commit()");
  }
});

test("content corrections, public projection and audit either commit together or remain retryable", async () => {
  const id = await article();
  await publishArticle(id);
  await sql.unsafe(`CREATE FUNCTION refuse_admin_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.actor = 'test-refuse-audit' THEN RAISE EXCEPTION 'audit unavailable'; END IF; RETURN NEW; END $$`);
  await sql.unsafe("CREATE TRIGGER refuse_admin_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_admin_audit()");
  try {
    const [before] = await sql`SELECT * FROM budgets WHERE service='jina'`;
    const input = { perMinute: 0, perHour: 100, perDay: 200, reason: "暂停", version: before!.updated_at.toISOString() };
    await assert.rejects(updateBudget("jina", input, "test-refuse-audit"), /audit unavailable/);
    assert.deepEqual((await sql`SELECT * FROM budgets WHERE service='jina'`)[0], before);
    await updateBudget("jina", input, "test");
    await assert.rejects(updateBudget("jina", { ...input, perMinute: 10, perDay: 300 }, "test"), { code: "conflict" });
    assert.equal((await sql`SELECT per_minute FROM budgets WHERE service='jina'`)[0]!.per_minute, 0);
    for (const write of [
      () => overrideFields(id, { fields: { title: "更正标题" }, version: 0, reason: "校正" }, "test-refuse-audit"),
      () => setVisibility(id, { visibility: "withdrawn", version: 0, reason: "校正" }, "test-refuse-audit"),
    ]) {
      await assert.rejects(write(), /audit unavailable/);
      assert.equal((await sql`SELECT 1 FROM editorial_overrides WHERE article_id = ${id}`).length, 0);
      const [p] = await sql`SELECT title, visibility FROM publications WHERE article_id = ${id}`;
      assert.equal(p!.title, "审查材料");
      assert.equal(p!.visibility, "public");
    }
  } finally {
    await sql.unsafe("DROP TRIGGER refuse_admin_audit ON audit_log; DROP FUNCTION refuse_admin_audit()");
  }
  await overrideFields(id, { fields: { title: "更正标题" }, version: 0, reason: "校正" }, "test");
  await assert.rejects(setVisibility(id, { visibility: "withdrawn", version: 0, reason: "过期页面" }, "test"), { code: "conflict" });
  const [p] = await sql`SELECT title, visibility FROM publications WHERE article_id = ${id}`;
  assert.equal(p!.title, "更正标题");
  assert.equal(p!.visibility, "public");
});

test("manual queue results distinguish duplicate and skipped submissions",async()=>{
  const id=await article();
  assert.equal((await fetchNow(sourceId,"test"))?.status,"queued");
  assert.deepEqual(await fetchNow(sourceId,"test"),{status:"existing",jobId:null});
  assert.equal((await rerun(id,"extract","request-first","test"))?.status,"queued");
  assert.deepEqual(await rerun(id,"extract","request-second","test"),{status:"existing",jobId:null});
  try{
    await sql`UPDATE sources SET participation_mode='isolated' WHERE id=${sourceId}`;
    assert.deepEqual(await rerun(id,"extract","request-third","test"),{status:"skipped",jobId:null});
  }finally{await sql`UPDATE sources SET participation_mode='editorial' WHERE id=${sourceId}`;}
});

test("repeating a completed command returns its job without resetting newer processing", async () => {
  await getBoss();
  for (const step of ["extract"] as const) {
    const id = await article();
    const key = `request-${step}-${T}`;
    const first = await rerun(id, step, key, "test");
    assert.ok(first?.jobId);
    await sql`UPDATE pgboss.job SET state = 'completed', completed_on = now() WHERE id = ${first.jobId}`;
    await sql`UPDATE articles SET processing_state = 'skipped', revision = revision + 1 WHERE id = ${id}`;
    const again = await rerun(id, step, key, "test");
    assert.deepEqual(again, first);
    const [state] = await sql`SELECT processing_state FROM articles WHERE id = ${id}`;
    assert.equal(state!.processing_state, "skipped");
    assert.equal((await sql`SELECT 1 FROM audit_log WHERE request_id = ${key}`).length, 1);
  }
});

test("a rejected SEO correction leaves both the decision and public indexing unchanged", async () => {
  const id = await article();
  await publishArticle(id);
  const [before] = await sql`SELECT seo_indexed_at, seo_excluded_at, indexable FROM publications WHERE article_id = ${id}`;
  await sql.unsafe(`CREATE FUNCTION refuse_admin_seo_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.actor = 'test-refuse-seo' THEN RAISE EXCEPTION 'audit unavailable'; END IF; RETURN NEW; END $$`);
  await sql.unsafe("CREATE TRIGGER refuse_admin_seo_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_admin_seo_audit()");
  try {
    await assert.rejects(setSeoIndexed(id, { indexed: true, reason: "人工收录" }, "test-refuse-seo"), /audit unavailable/);
    const [after] = await sql`SELECT seo_indexed_at, seo_excluded_at, indexable FROM publications WHERE article_id = ${id}`;
    assert.deepEqual(after, before);
  } finally {
    await sql.unsafe("DROP TRIGGER refuse_admin_seo_audit ON audit_log; DROP FUNCTION refuse_admin_seo_audit()");
  }
  await setSeoIndexed(id, { indexed: true, reason: "人工收录" }, "test");
  const [indexed] = await sql`SELECT seo_indexed_at, seo_excluded_at, indexable FROM publications WHERE article_id = ${id}`;
  assert.ok(indexed!.seo_indexed_at);
  assert.equal(indexed!.seo_excluded_at, null);
  assert.equal(indexed!.indexable, true);
  await setSeoIndexed(id, { indexed: false, reason: "取消收录" }, "test");
  const [excluded] = await sql`SELECT seo_indexed_at, seo_excluded_at, indexable FROM publications WHERE article_id = ${id}`;
  assert.equal(excluded!.seo_indexed_at, null);
  assert.ok(excluded!.seo_excluded_at);
  assert.equal(excluded!.indexable, false);
});

test("bad admin input is a client error and never starts processing", async () => {
  const token = `admin-session-${T}`;
  const [user] = await sql`INSERT INTO admin_users (display_name) VALUES ('Review') RETURNING id`;
  const claims = { appId: "test-session-app", unionId: "test-session-user", email: null };
  process.env.FEISHU_LOGIN_APP_ID = claims.appId;
  process.env.FEISHU_LOGIN_APP_SECRET = "test-app-secret";
  config.adminUnionIds = [claims.unionId];
  const binding = createHmac("sha256", process.env.SESSION_SECRET!).update(JSON.stringify(["admin-session-v1", "feishu", claims])).digest("hex");
  await sql`INSERT INTO admin_sessions (id_hash, user_id, csrf_token, expires_at, auth_method, auth_binding, auth_claims) VALUES (${sha256(token)}, ${user!.id}, 'review-csrf', now() + interval '1 hour', 'feishu', ${binding}, ${sql.json(claims)})`;
  const headers = { cookie: `agidawn_admin=${token}`, "x-csrf-token": "review-csrf", "idempotency-key": `invalid-${T}` };
  const legacy={group:null,reason:"older client"};
  const oldPath=await app.inject({method:"POST",url:"/api/admin/processing/requeue",headers,payload:legacy});
  assert.equal(oldPath.statusCode,404);
  const unconfirmed=await app.inject({method:"POST",url:"/api/admin/processing/requeue-confirmed",headers,payload:legacy});
  assert.equal(unconfirmed.statusCode,400);
  const source = await app.inject({ method: "POST", url: "/api/admin/sources", headers, payload: { id: "bad" } });
  assert.equal(source.statusCode, 400);
  for (const kind of ["mp_account","external","unknown"]) {
    const preview=await app.inject({method:"POST", url:"/api/admin/sources/preview", headers, payload:{id:"sample",kind,config:{}}});
    assert.equal(preview.statusCode,400);
    assert.match(preview.json().detail,/不支持预览/);
  }
  const id = await article();
  await sql`UPDATE articles SET processing_state = 'skipped' WHERE id = ${id}`;
  const response = await app.inject({ method: "POST", url: `/api/admin/content/${id}/rerun`, headers, payload: { step: "typo" } });
  assert.equal(response.statusCode, 400);
  const [state] = await sql`SELECT processing_state FROM articles WHERE id = ${id}`;
  assert.equal(state!.processing_state, "skipped");
});
