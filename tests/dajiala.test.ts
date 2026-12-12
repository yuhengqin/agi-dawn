// WeChat accounts through Dajiala: a body that failed for a passing reason is fetched again on the
// next check and the article goes back to analysis; a body already stored is not bought again; the key
// the requests carry in their query never follows a redirect to another origin.
import { gate, Reply, stub, tag, disconnect } from "./setup.ts";
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { config } from "@agidawn/backend/config";
import { closeDb, sql } from "@agidawn/backend/db";
import { stopBoss } from "@agidawn/backend/jobs/queue";
import { mpArticle } from "@agidawn/backend/providers/dajiala";
import { logicalKeyFor } from "@agidawn/backend/providers/receipts";
import { checkMpAccount } from "@agidawn/backend/sources/mp";

const T = tag();
const MP_SOURCE = `test-mp-${T}`;

// Dajiala: one new post whose body answers 503 the first time.
const MP_URL = `https://mp.weixin.qq.com/s/test-${T}`;
let bodyCalls = 0;
const dajiala = await stub((_hit, req) => {
  if (req.url.startsWith("/fbmain/monitor/v3/post_history")) {
    return { code: 0, data: [{ position: 1, url: MP_URL, title: `公众号文章 ${T}`, post_time: Math.floor(Date.now() / 1000) - 3600, digest: "摘要", sn: `sn-${T}` }], remain_money: 100 };
  }
  bodyCalls += 1;
  if (bodyCalls === 1) return new Reply(503, { error: "busy" });
  return { code: 0, title: `公众号文章 ${T}`, content: `<p>正文第一段 ${T}</p><p>正文第二段</p>`, author: "作者", desc: "描述" };
});

process.env.DAJIALA_BASE_URL = dajiala.url;
process.env.DAJIALA_KEY = "test-key";
config.allowPrivateNetworkFetch = true;

before(async () => {
  await sql`UPDATE budgets SET per_minute = 1000, per_hour = 10000, per_day = 100000 WHERE service = 'dajiala'`;
  await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, cursor, next_fetch_at)
            VALUES (${MP_SOURCE}, 'Test mp', 'mp_account', ${sql.json({ ghid: `gh_${T}` })}, 'T1', 'editorial',
                    ${sql.json({ lastCheckedAt: new Date().toISOString() })}, '2100-01-01')`;
});
after(async () => {
  await dajiala.close();
  await stopBoss();
  await closeDb();
});

test("a WeChat body that failed for a passing reason is fetched on the next check without analysis", async () => {
  const article = async () =>
    (await sql<{ body_status: string; revision: number; retry: { attempts: number } | null }[]>`
      SELECT body_status, revision, raw->'dajiala'->'bodyRetry' AS retry FROM articles WHERE source_id = ${MP_SOURCE}`)[0]!;

  const first = await checkMpAccount(MP_SOURCE, "manual");
  assert.equal(first.status, "ok");
  assert.deepEqual({ ...(await article()) }, { body_status: "none", revision: 1, retry: { attempts: 1, error: 'dajiala HTTP 503: {"error":"busy"}' } });

  const second = await checkMpAccount(MP_SOURCE, "manual");
  assert.equal(second.status, "ok");
  assert.equal(bodyCalls, 2, "the body is asked for once more");
  const now = await article();
  assert.deepEqual([now.body_status, now.revision, now.retry], ["ok", 2, null], "the body arrives as a new revision and retrying stops");
  const [queued] = await sql<{ processing_state: string }[]>`SELECT processing_state FROM articles WHERE source_id = ${MP_SOURCE}`;
  assert.equal(queued!.processing_state, "skipped", "the stored body needs no model processing");

  await checkMpAccount(MP_SOURCE, "manual");
  assert.equal(bodyCalls, 2, "a body already stored is not bought again");
});

test("a paused account cannot receive a body or retry flag from its old scheduled check", async () => {
  const entered = gate(), release = gate(), id = "mp-race-"+tag();
  await sql`INSERT INTO sources (id,name,kind,config) VALUES (${id},'race','mp_account',${sql.json({ghid:id})})`;
  const provider = await stub(async (_n,req) => {
    if (req.url.includes("post_history")) return {code:0,data:[{position:1,url:MP_URL+"-later",title:"Later",
      post_time:Math.floor(Date.now()/1000)-300,sn:id}],remain_money:100};
    entered.open();
    await release.promise;
    return new Reply(503,{error:"busy"});
  });
  process.env.DAJIALA_BASE_URL = provider.url;
  try {
    const old = checkMpAccount(id,"schedule");
    await entered.promise;
    await sql`UPDATE sources SET enabled=false,health='paused' WHERE id=${id}`;
    release.open();
    assert.equal((await old).status, "skipped");
    assert.equal((await sql`SELECT 1 FROM articles WHERE source_id=${id}`).length,0);
    assert.equal((await sql`SELECT health FROM sources WHERE id=${id}`)[0]!.health,"paused");
  } finally {
    release.open(); process.env.DAJIALA_BASE_URL = dajiala.url; await provider.close();
  }
});

test("one lost body preserves its listing and leaves the rest of the account usable", async () => {
  const id="lost-"+tag();
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${id},'lost','mp_account',${sql.json({ghid:id})})`;
  const posts=["First","Second"].map((title,i)=>({title,position:i+1,url:MP_URL+"-"+title,
    sn:id+title,digest:"Summary "+i,post_time:Math.floor(Date.now()/1000)-300-i}));
  let lost=0, received=0, checks=0;
  const provider=await stub((_hit,req)=>{
    if(req.url.includes("post_history")){
      const first={...posts[0]!,sn:undefined,url:posts[0]!.url+"?scene="+(++checks)};
      return {code:0,data:[first,posts[1]],remain_money:100};
    }
    if(new URL(req.url,"http://localhost").searchParams.get("url")?.startsWith(posts[0]!.url+"?")){lost++;return disconnect;}
    received++;return {code:0,title:"Second",content:"<p>Available body</p>"};
  });
  process.env.DAJIALA_BASE_URL=provider.url;
  try {
    for(let round=0;round<2;round++){
      const result=await checkMpAccount(id,round ? "manual" : "schedule");
      assert.equal(result.status,"ok");
      assert.equal(checks,round+1);
      const rows=await sql`SELECT title,excerpt,body_status,raw->'dajiala'->'bodyRetry' AS retry
        FROM articles WHERE source_id=${id} ORDER BY title`;
      assert.equal(rows.length,2);
      assert.equal(rows[0]!.excerpt,"Summary 0");
      assert.equal(rows[0]!.body_status,"none");
      assert.equal(rows[0]!.retry.attempts,0);
      assert.equal(rows[1]!.body_status,"ok");
      assert.equal(lost,1);assert.equal(received,1);
    }
  } finally { process.env.DAJIALA_BASE_URL=dajiala.url;await provider.close(); }
});

for (const variant of ["absent", "stable", "changed"]) test(`a takeover before the first insert shares the body across tracking links (sn ${variant})`, async () => {
  const id = "first-" + tag(), url = MP_URL + "-" + id;
  const entered = gate(), takeover = gate(), release = gate();
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${id},'first','mp_account',${sql.json({ghid:id})})`;
  let lists = 0, first = 0, second = 0;
  const provider = await stub(async (_hit, req) => {
    if (req.url.includes("post_history")) {
      if (++lists === 2) takeover.open();
      const now = Math.floor(Date.now() / 1000);
      const sn = variant === "absent" ? undefined : variant === "stable" ? id : id + lists;
      return {code:0, data:[
        {title:"First", position:1, url:url+"?scene="+lists, sn, post_time:now-60},
        {title:"Second", position:2, url:url+"-second", post_time:now-120},
      ]};
    }
    if (new URL(req.url, "http://localhost").searchParams.get("url")?.startsWith(url+"?")) {
      if (++first === 1) { entered.open(); await release.promise; return disconnect; }
    } else second++;
    return {code:0, content:"<p>Available body</p>"};
  });
  process.env.DAJIALA_BASE_URL = provider.url;
  try {
    const old = checkMpAccount(id, "schedule");
    await entered.promise;
    assert.equal((await sql`SELECT 1 FROM articles WHERE source_id=${id}`).length, 0);
    const latest = checkMpAccount(id, "manual");
    await takeover.promise;
    release.open();
    assert.deepEqual((await Promise.all([old, latest])).map(r => r.status), ["skipped", "ok"]);
    assert.equal((await checkMpAccount(id, "schedule")).status, "ok");
    assert.deepEqual([first, second], [1, 1]);
    const receipts = await sql`SELECT status, attempts FROM receipts WHERE subject=${id} AND purpose='mp_article' ORDER BY id`;
    assert.deepEqual(receipts.map(r => [r.status, r.attempts]), [["unknown", 1], ["received", 1]]);
    const rows = await sql`SELECT title, body_status, raw#>>'{dajiala,bodyRetry,attempts}' AS retries
      FROM articles WHERE source_id=${id} ORDER BY title`;
    assert.deepEqual(rows.map(r => [r.title, r.body_status, r.retries]), [["First","none","0"], ["Second","ok",null]]);
  } finally {
    release.open(); process.env.DAJIALA_BASE_URL = dajiala.url; await provider.close();
  }
});

test("legacy WeChat receipts match the stored URL even before insertion, without conflating distinct posts", async () => {
  const id = "legacy-" + tag(), url = MP_URL + "-" + id;
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${id},'legacy','mp_account',${sql.json({ghid:id})})`;
  for (const [suffix, status] of [["a","unknown"], ["b","received"]] as const) {
    const link = url + suffix + "?scene=1";
    const key = logicalKeyFor({service:"dajiala", purpose:"mp_article", identity:{article:suffix === "a" ? link : id}});
    await sql`INSERT INTO receipts(logical_key, service, purpose, subject, status, request, response)
      VALUES(${key},'dajiala','mp_article',${id},${status},${sql.json({url:link})},
        ${status === "received" ? sql.json({content:"<p>Stored answer</p>"}) : null})`;
  }
  const calls: string[] = [];
  const provider = await stub((_hit, req) => {
    if (req.url.includes("post_history")) return {code:0, data:["a","b","c"].map((suffix, i) => ({
      url:url+suffix+"?scene=2", sn:suffix === "c" ? id : undefined, title:suffix, position:i+1, post_time:Math.floor(Date.now()/1000)-60-i,
    }))};
    calls.push(new URL(req.url, "http://localhost").searchParams.get("url")!);
    return {code:0,content:"<p>New answer</p>"};
  });
  process.env.DAJIALA_BASE_URL = provider.url;
  try {
    assert.equal((await checkMpAccount(id, "schedule")).status, "ok");
    assert.deepEqual(calls, [url+"c?scene=2"]);
    const rows = await sql`SELECT title, body_text FROM articles WHERE source_id=${id} ORDER BY title`;
    assert.deepEqual(rows.map(r => [r.title, r.body_text]), [["a",null],["b","Stored answer"],["c","New answer"]]);
  } finally { process.env.DAJIALA_BASE_URL = dajiala.url; await provider.close(); }
});

test("overlapping account checks share a pending paid body without spending the last retry", async () => {
  const entered = gate(), release = gate(), id="overlap-"+tag(), url=MP_URL+"-overlap";
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${id},'overlap','mp_account',${sql.json({ghid:id})})`;
  let bodyCalls = 0;
  const provider = await stub(async (_hit,req) => {
    if (req.url.includes("post_history")) return {code:0,data:[{position:1,url,title:"Shared",
      post_time:Math.floor(Date.now()/1000)-300,sn:id}],remain_money:100};
    if (++bodyCalls < 3) return new Reply(503,{error:"busy"});
    entered.open(); await release.promise;
    return {code:0,title:"Shared",content:"<p>Recovered body</p>"};
  });
  process.env.DAJIALA_BASE_URL = provider.url;
  try {
    await checkMpAccount(id,"manual");
    await checkMpAccount(id,"manual");
    const old = checkMpAccount(id,"manual");
    await entered.promise;
    const latest = checkMpAccount(id,"schedule");
    await new Promise(resolve=>setTimeout(resolve,250));
    release.open();
    assert.equal((await old).status,"skipped");
    assert.equal((await latest).status,"ok");
    const [article]=await sql`SELECT body_status,body_text FROM articles WHERE source_id=${id}`;
    assert.equal(article!.body_status,"ok");
    assert.match(article!.body_text,/Recovered body/);
    assert.equal(bodyCalls,3);
  } finally {
    release.open(); process.env.DAJIALA_BASE_URL = dajiala.url; await provider.close();
  }
});

/** A plain HTTP origin for redirect answers; `hits` records every request it receives. */
async function origin(answer: (url: URL, res: http.ServerResponse) => void) {
  const hits: string[] = [];
  const server = http.createServer((req, res) => { hits.push(req.url!); answer(new URL(req.url!, "http://origin"), res); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { hits, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test("the Dajiala key never follows a redirect to another origin; a same-origin redirect still works", async () => {
  const json = (res: http.ServerResponse) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"code":0,"title":"fixture","content":"fixture"}'); };
  const elsewhere = await origin((_url, res) => json(res));
  let cross = true;
  const provider = await origin((url, res) => {
    if (url.pathname !== "/fbmain/monitor/v3/article_detail") return json(res);
    res.writeHead(302, { location: cross ? `${elsewhere.url}/provider${url.search}` : `/provider-final${url.search}` });
    res.end();
  });
  const saved = process.env.DAJIALA_BASE_URL;
  process.env.DAJIALA_BASE_URL = provider.url;
  try {
    await assert.rejects(mpArticle("https://example.org/cross", { subject: `${T}-cross`, identity: `${T}-cross` }), /redirect/i);
    assert.equal(elsewhere.hits.length, 0, "the key never reaches another origin");
    cross = false;
    assert.equal((await mpArticle("https://example.org/same", { subject: `${T}-same`, identity: `${T}-same` })).content, "fixture");
    assert.equal(new URL(provider.hits.at(-1)!, provider.url).searchParams.get("key"), "test-key");
  } finally {
    process.env.DAJIALA_BASE_URL = saved;
    await provider.close();
    await elsewhere.close();
  }
});
