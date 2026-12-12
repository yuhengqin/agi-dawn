// An X account renamed under us: a search by the old handle finds nothing and still succeeds, so the
// account only looks quiet. Accounts quiet for a day are looked up by their newest stored post; a new
// author handle replaces the old one in the source, and the posts since that post are read at once.
import { gate, Reply, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { config } from "@agidawn/backend/config";
import { closeDb, sql } from "@agidawn/backend/db";
import { stopBoss } from "@agidawn/backend/jobs/queue";
import { republishKey } from "@agidawn/backend/jobs/publication";
import { collectSource, collectXShard } from "@agidawn/backend/sources/collect";
import { followXRenames } from "@agidawn/backend/sources/x-renames";
import { ProviderRejectedError } from "@agidawn/backend/providers/receipts";

const DAY = 86400_000;
const PRIVATE_MESSAGE = "Forbidden: Requested resource cannot be viewed due to user's privacy settings";
let privateResponse = { status: 403, message: PRIVATE_MESSAGE };
/** Every stored post the provider knows: who wrote it now (null when it is gone), or "private". */
const authors = new Map<string, string | null>();
/** Posts made after a rename, by their new handle. */
const later: Array<{ id: string; handle: string }> = [];
const lookups: string[] = [];
const searches: string[] = [];
let hold: {handle:string; entered:ReturnType<typeof gate<void>>; release:ReturnType<typeof gate<void>>} | undefined;
let paging: string | undefined;
const socialdata = await stub(async (_hit, req) => {
  const url = new URL(req.url, "http://stub");
  const lookup = /^\/twitter\/tweets\/(\d+)$/.exec(url.pathname);
  if (lookup) {
    lookups.push(lookup[1]!);
    const author = authors.get(lookup[1]!);
    if (author === "private") return new Reply(privateResponse.status, { status: "error", message: privateResponse.message });
    if (!author) return new Reply(404, { status: "error", message: "Tweet not found" });
    return { id_str: lookup[1], tweet_created_at: new Date().toISOString(), full_text: "old post", user: { name: "x", screen_name: author } };
  }
  const q = url.searchParams.get("query") ?? "";
  searches.push(q);
  const handles = new Set([...q.matchAll(/from:(\w+)/g)].map((m) => m[1]!.toLowerCase()));
  const since = BigInt(/since_id:(\d+)/.exec(q)?.[1] ?? "0");
  const tweets = later.filter((p) => handles.has(p.handle.toLowerCase()) && BigInt(p.id) > since).reverse()
    .map((p) => ({ id_str: p.id, tweet_created_at: new Date().toISOString(), full_text: `Later post ${p.id}`, lang: "en", user: { name: p.handle, screen_name: p.handle } }));
  if (hold && handles.has(hold.handle)) {
    const block = hold;
    hold = undefined;
    block.entered.open();
    await block.release.promise;
  }
  if (paging && handles.has(paging) && tweets.length) {
    const page = Number(url.searchParams.get("cursor") ?? 0);
    return {tweets:[tweets[page]], next_cursor:page+1<tweets.length?String(page+1):null};
  }
  return { tweets, next_cursor: null };
});
process.env.SOCIALDATA_BASE_URL = socialdata.url;
process.env.SOCIALDATA_API_KEY = "test-key";
config.allowPrivateNetworkFetch = true;

before(async () => {
  await sql`UPDATE budgets SET per_minute = 1000, per_hour = 10000, per_day = 100000 WHERE service = 'socialdata'`;
});
after(async () => {
  await socialdata.close();
  await stopBoss();
  await closeDb();
});

/**
 * One test's accounts: the stored query and name, and the stored posts, newest first — age in days and
 * who wrote it now (null when the post is gone, "private" for a private account). The rename check reads
 * every quiet account, so an earlier test's accounts are removed first.
 */
async function accounts() {
  await sql`DELETE FROM articles WHERE source_id LIKE 'test-xr-%'`;
  await sql`DELETE FROM sources WHERE id LIKE 'test-xr-%'`;
  const T = tag();
  const base = BigInt(Date.now() - 3 * DAY - 1288834974657) << 22n;
  const tid = (n: number) => String(base + BigInt(n));
  const h = (name: string) => `${name}${T}`.slice(0, 15);
  const post = (n: number, ageDays: number, now: string | null) => ({ n, ageDays, now });
  const all = {
    aa_private: { query: `from:${h("private")} -filter:replies`, name: "Private account", posts: [post(54, 3, "private"), post(55, 4, null)] },
    renamed: { query: `from:${h("olda")} -filter:replies`, name: `X：A (@${h("olda")})`, posts: [post(1, 3, h("newa"))] },
    keywords: { query: `from:${h("oldf")} -filter:replies (Grok OR xAI)`, name: `X：F (@${h("oldf")})`, posts: [post(2, 3, h("newf"))] },
    // The newest post was deleted; an older one still names the account.
    olderpost: { query: `from:${h("oldg")} -filter:replies`, name: `X：G (@${h("oldg")})`, posts: [post(7, 3, null), post(8, 5, h("newg"))] },
    recased: { query: `from:${h("caseb")} -filter:replies`, name: `X：B (@${h("caseb")})`, posts: [post(3, 3, h("caseb").toUpperCase())] },
    active: { query: `from:${h("livec")} -filter:replies`, name: `X：C (@${h("livec")})`, posts: [post(4, 0.1, h("newc"))] },
    deleted: { query: `from:${h("gone")} -filter:replies`, name: `X：D (@${h("gone")})`, posts: [post(5, 3, null), post(51, 4, null), post(52, 5, null), post(53, 6, null)] },
    paused: { query: `from:${h("pause")} -filter:replies`, name: `X：E (@${h("pause")})`, posts: [post(6, 3, h("newe"))] },
  };
  type Key = keyof typeof all;
  const id = (k: Key) => `test-xr-${k}-${T}`;
  const watermark = tid(900);
  for (const [k, a] of Object.entries(all) as Array<[Key, (typeof all)[Key]]>) {
    await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, enabled, cursor, next_fetch_at)
              VALUES (${id(k)}, ${a.name}, 'x_search', ${sql.json({ query: a.query, searchType: "Latest" })}, 'T1_5', 'editorial', ${k !== "paused"},
                      ${sql.json({ initializedAt: new Date(Date.now() - 30 * DAY).toISOString(), lastTweetId: watermark, lastOkAt: new Date(Date.now() - 5 * 60_000).toISOString() })}, '2100-01-01')`;
    const handle = /from:(\w+)/.exec(a.query)![1]!;
    for (const p of a.posts) {
      authors.set(tid(p.n), p.now);
      const at = new Date(Date.now() - p.ageDays * DAY);
      await sql`INSERT INTO articles (id, source_id, identity_key, url, title, published_at, discovered_at, timeline_at, x_post)
                VALUES (${`xr-${p.n}-${T}`}, ${id(k)}, ${`x:${tid(p.n)}`}, ${`https://x.com/${handle}/status/${tid(p.n)}`}, 'old post', ${at}, ${at}, ${at},
                        ${sql.json({ tweetId: tid(p.n), handle, authorName: handle, text: "old post" })})`;
    }
  }
  // Posted after the rename, newer than the newest stored post, by the renamed accounts.
  later.push({ id: tid(10), handle: h("newa") }, { id: tid(11), handle: h("newa") }, { id: tid(12), handle: h("newf") }, { id: tid(13), handle: h("newg") });
  const source = async (k: Key) => (await sql<{ name: string; config: { query: string }; cursor: { lastTweetId: string; lastOkAt: string } }[]>`
    SELECT name, config, cursor FROM sources WHERE id = ${id(k)}`)[0]!;
  return { all, id, h, tid, watermark, source, newest: (k: Key) => tid(all[k].posts[0]!.n) };
}

test("a quiet account under a new handle is followed, and its posts since the newest stored one are read", async () => {
  const { all, id, h, tid, watermark, source, newest } = await accounts();
  const result = await followXRenames({ pauseMs: 0 });
  assert.deepEqual(result.renamed.map((r) => [r.sourceId, r.from, r.to]).sort(), [
    [id("keywords"), h("oldf"), h("newf")], [id("olderpost"), h("oldg"), h("newg")], [id("renamed"), h("olda"), h("newa")],
  ].sort());

  assert.deepEqual(result.privateAccounts, [id("aa_private")]);
  assert.equal(result.checked, 6, "all quiet accounts are attempted, with private ones reported separately");
  const privateAccount = await source("aa_private");
  assert.deepEqual([privateAccount.name, privateAccount.config.query], [all.aa_private.name, all.aa_private.query]);
  assert.ok(!lookups.includes(tid(55)), "a private account does not spend lookups on older posts");
  assert.equal((await sql`SELECT 1 FROM audit_log WHERE subject = ${`source:${id("aa_private")}`}`).length, 0, "no identity is changed without readable evidence");
  const [refusal] = await sql<{ status: string }[]>`SELECT status FROM receipts WHERE purpose = 'x_rename_check' AND subject = ${`source:${id("aa_private")}`}`;
  assert.equal(refusal?.status, "failed", "the actual refusal remains recorded");

  const a = await source("renamed");
  assert.equal(a.config.query, `from:${h("newa")} -filter:replies`);
  assert.equal(a.name, `X：A (@${h("newa")})`, "the name names the account by its new handle");
  assert.equal((await source("keywords")).config.query, `from:${h("newf")} -filter:replies (Grok OR xAI)`, "the rest of a query stays");

  const [audited] = await sql<{ actor: string; reason: string; before: { config: { query: string } }; after: { config: { query: string } } }[]>`
    SELECT actor, reason, before, after FROM audit_log WHERE subject = ${`source:${id("renamed")}`} AND action = 'source.update'`;
  assert.equal(audited!.actor, "system");
  assert.ok(audited!.reason.includes(`@${h("olda")}`) && audited!.reason.includes(`@${h("newa")}`));
  assert.deepEqual([audited!.before.config.query, audited!.after.config.query], [all.renamed.query, a.config.query]);
  const [queued] = await sql<{ value: { status: string } }[]>`SELECT value FROM settings WHERE key = ${republishKey(id("renamed"))}`;
  assert.equal(queued?.value.status, "queued", "public rows carrying the source name are re-derived");

  assert.ok(searches.some((q) => q.includes(`from:${h("newa")}`) && q.endsWith(`since_id:${newest("renamed")}`)), "read again from the newest stored post");
  assert.ok(searches.some((q) => q.includes(`from:${h("newg")}`) && q.endsWith(`since_id:${newest("olderpost")}`)), "also when an older post named the account");
  const stored = await sql<{ source_id: string; n: number }[]>`
    SELECT source_id, count(*)::int AS n FROM articles WHERE source_id IN ${sql([id("renamed"), id("keywords")])} GROUP BY 1`;
  assert.deepEqual(Object.fromEntries(stored.map((r) => [r.source_id, r.n])), { [id("renamed")]: 3, [id("keywords")]: 2 }, "posts made after the rename are collected");
  assert.equal((await source("olderpost")).config.query, `from:${h("newg")} -filter:replies`);
  assert.equal(a.cursor.lastTweetId, watermark, "reading again does not move the shard's coverage back");
});

test("accounts that still post, keep their handle in another case, lost their posts or are paused stay as they are", async () => {
  const { all, tid, source, newest } = await accounts();
  await followXRenames({ pauseMs: 0 });
  for (const k of ["recased", "active", "deleted", "paused"] as const) {
    const s = await source(k);
    assert.deepEqual([s.config.query, s.name], [all[k].query, all[k].name], k);
  }
  assert.ok(lookups.includes(newest("recased")), "quiet accounts are looked up");
  assert.deepEqual(all.deleted.posts.map((p) => lookups.filter((l) => l === tid(p.n)).length), [1, 1, 1, 0], "the three newest stored posts at most");
  assert.ok(!lookups.includes(newest("active")), "an account with a post in the last day proves its handle");
  assert.ok(!lookups.includes(newest("paused")), "paused accounts are not looked up");
});

test("a single-source run taking over a rename inherits the missed interval and reports the superseded run", async () => {
  const {id,h,watermark,source}=await accounts();
  const target=id("renamed");
  const blocked=hold={handle:h("newa").toLowerCase(),entered:gate(),release:gate()};
  const follow=followXRenames({pauseMs:0});
  await blocked.entered.promise;
  const takeover=collectSource(target);
  try {
    for(let i=0;i<200;i++){
      if((await sql`SELECT 1 FROM fetch_runs WHERE source_id=${target} AND status='skipped'`).length)break;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
  } finally {blocked.release.open();}
  const [result,report]=await Promise.all([takeover,follow]);
  assert.equal(result.created,2);
  const rename=report.renamed.find(entry=>entry.sourceId===target)!;
  assert.equal(rename.found,0);
  assert.equal(rename.status,"skipped");
  assert.equal(rename.created,0);
  assert.equal((await source("renamed")).cursor.lastTweetId,watermark);
  assert.equal((await sql`SELECT 1 FROM articles WHERE source_id=${target}`).length,3);
});

for (const minutes of [5, 17, 31]) test(`a shard after a rename replay at +${minutes} min covers posts since the paid first page`, async t => {
  const start = Math.floor(Date.now() / 1_800_000) * 1_800_000 + 60_000 - minutes * DAY;
  t.mock.timers.enable({apis:["Date"], now:start});
  const {id, h, newest} = await accounts();
  const target = id("renamed"), handle = h("newa");
  await sql`UPDATE sources SET enabled=false WHERE id<>${target} AND kind='x_search'`;
  const offset = searches.length;
  await sql`CREATE FUNCTION fail_rename_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'interrupted first page'; END $$`;
  await sql`CREATE TRIGGER fail_rename BEFORE INSERT ON articles FOR EACH ROW EXECUTE FUNCTION fail_rename_insert()`;
  try {
    const report = await followXRenames({pauseMs:0});
    assert.equal(report.renamed.find(row => row.sourceId === target)?.status, "failed");
  } finally {
    await sql`DROP TRIGGER fail_rename ON articles`;
    await sql`DROP FUNCTION fail_rename_insert()`;
  }
  const [failed] = await sql`SELECT cursor FROM sources WHERE id=${target}`;
  assert.equal(failed!.cursor.xRename.since, newest("renamed"));
  const [receipt] = await sql`SELECT status FROM receipts WHERE subject=${"source:"+target} AND purpose='source_fetch'`;
  assert.equal(receipt?.status, "received");
  if (minutes === 5) await sql`UPDATE receipts SET request=request-'requestedAt'
    WHERE subject=${"source:"+target} AND purpose='source_fetch'`;
  const snowflake = (minute: number) => BigInt(start + minute * 60_000 - 1288834974657) << 22n;
  t.mock.timers.setTime(start + 4 * 60_000);
  const post = String(snowflake(4));
  later.push({id:post, handle});
  t.mock.timers.setTime(start + minutes * 60_000);
  const resumed = await collectSource(target);
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.created, minutes === 31 ? 3 : 2);
  assert.equal(searches.length - offset, minutes === 31 ? 2 : 1);
  assert.equal((await collectXShard("resume-"+minutes,[target])).status, "ok");
  const boundary = /since_id:(\d+)/.exec(searches.at(-1)!)![1]!;
  assert.equal((await sql`SELECT 1 FROM articles WHERE identity_key=${"x:"+post} AND source_id=${target}`).length, 1);
  // The old receipt only identifies the half-hour window, which opened one minute before start.
  const covered = minutes === 31 ? 31 : minutes === 5 ? -1 : 0;
  assert.equal(BigInt(boundary), snowflake(covered - 10), searches.at(-1)!);
});

test("a rename continues across page limits without a queued shard skipping the remainder", async t => {
  const start = Date.now();
  t.mock.timers.enable({apis:["Date"], now:start});
  const {id,h,tid,source}=await accounts();
  const target=id("renamed");
  paging=h("newa").toLowerCase();
  try {
    for(let i=100;i<122;i++)later.push({id:tid(i),handle:h("newa")});
    await followXRenames({pauseMs:0});
    assert.equal((await collectXShard("old-plan",[target])).status,"skipped");
    for(let i=0;i<2;i++) {
      t.mock.timers.setTime(start + (i+1)*20*60_000);
      assert.equal((await collectSource(target)).status,"ok");
      assert.equal(Date.parse((await source("renamed")).cursor.lastOkAt), start);
    }
    assert.equal((await sql`SELECT 1 FROM articles WHERE source_id=${target}`).length,25);
    assert.equal((await collectXShard("after-replay",[target])).status,"ok");
  } finally {paging=undefined;}
});

test("a quiet account is looked up again the next day, not answered from the day before", async () => {
  const { newest } = await accounts();
  const looked = () => lookups.filter((l) => l === newest("recased")).length;
  await followXRenames({ pauseMs: 0 });
  assert.equal(looked(), 1);
  await followXRenames({ pauseMs: 0 });
  assert.equal(looked(), 1, "the same day reuses the answer");
  await followXRenames({ now: Date.now() + DAY, pauseMs: 0 });
  assert.equal(looked(), 2);
});

test("other permission refusals and provider failures still fail the rename check", async () => {
  await accounts();
  try {
    for (const [index, failure] of [
      { status: 403, message: "Forbidden: account permission required" },
      { status: 401, message: PRIVATE_MESSAGE },
      { status: 429, message: "Rate limit exceeded" },
      { status: 503, message: "Service unavailable" },
    ].entries()) {
      privateResponse = failure;
      await assert.rejects(followXRenames({ now: Date.now() + index * DAY, pauseMs: 0 }),
        (error: unknown) => error instanceof ProviderRejectedError && error.status === failure.status);
    }
  } finally { privateResponse = { status: 403, message: PRIVATE_MESSAGE }; }
});
