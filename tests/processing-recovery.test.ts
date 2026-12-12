// Receipt recovery must preserve billing and queue state, while body refresh keeps the last good body.
import { gate, tag, stub, Reply } from "./setup.ts";
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { closeDb, sql } from "@agidawn/backend/db";
import { upsertMaterial } from "@agidawn/backend/content/materials";
import { getBoss, QUEUES, stopBoss } from "@agidawn/backend/jobs/queue";
import { releaseReceipt } from "@agidawn/backend/operations/recover";
import {createServer} from "node:http";
import {once} from "node:events";
import {extractArticleBody} from "@agidawn/backend/content/extract";
import {setVisibility} from "@agidawn/backend/operations/editorial";
import {canReadArticleBody} from "@agidawn/backend/publication/access";
import {logicalKeyFor} from "@agidawn/backend/providers/receipts";
import {jinaRead} from "@agidawn/backend/providers/jina";
import {config} from "@agidawn/backend/config";
import {queueProcessing,processArticle,requeueFailed} from '@agidawn/backend/jobs/content';

import { runsOverview, requeueFailedArticles } from "@agidawn/backend/admin/runs";
import { navCounts } from "@agidawn/backend/admin/navigation";

const T = tag();
const SOURCE = `recovery-${T}`;

before(async () => {
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,next_fetch_at)
    VALUES (${SOURCE},'Recovery','rss','T1','editorial','2100-01-01')`;
});

test('a queued body refresh preserves its full token precision on success and bounded failure',async()=>{
  config.allowPrivateNetworkFetch=true;
  const content='A complete replacement body with technical details and a reliable rendering. '.repeat(12);
  let fail=false;
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end(fail?'<html><body>Unavailable</body></html>':`<html><body><article><p>${content}</p></article></body></html>`);});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const provider=await stub(()=>new Reply(503,{error:'local fallback failure'}));
  const prior={key:process.env.JINA_API_KEY,base:process.env.JINA_BASE_URL};process.env.JINA_API_KEY='test-key';process.env.JINA_BASE_URL=provider.url;
  await sql`UPDATE budgets SET per_minute=1000,per_hour=1000,per_day=1000 WHERE service='jina'`;
  try {
    const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
    const create=async(suffix:string)=>(await upsertMaterial({sourceId:SOURCE,url:origin+'/'+suffix,title:'Refresh '+suffix,bodyHtml:'<p>Last good body</p>',bodyText:'Last good body',bodyStatus:'ok',via:'fetch'})).articleId;
    const start=async(id:string)=>{await queueProcessing(id,{refresh:true});await sql`UPDATE articles SET body_refresh_requested_at=date_trunc('milliseconds',body_refresh_requested_at)+interval '123 microseconds' WHERE id=${id}`;};
    const success=await create('success');await start(success);
    assert.equal((await processArticle(success)).state,'ready');
    const [ready]=await sql`SELECT body_refresh_requested_at,processing_state,body_text FROM articles WHERE id=${success}`;
    assert.equal(ready!.body_refresh_requested_at,null);assert.equal(ready!.processing_state,'skipped');assert.ok(ready!.body_text.includes(content.trim()));
    const failure=await create('failure');await start(failure);fail=true;
    for(let n=1;n<=3;n++) {await processArticle(failure);const [row]=await sql`SELECT processing_attempts,processing_state,body_html FROM articles WHERE id=${failure}`;assert.equal(row!.processing_attempts,n);assert.equal(row!.processing_state,n===3?'failed':'new');assert.equal(row!.body_html,'<p>Last good body</p>');}
  }finally{if(prior.key===undefined)delete process.env.JINA_API_KEY;else process.env.JINA_API_KEY=prior.key;if(prior.base===undefined)delete process.env.JINA_BASE_URL;else process.env.JINA_BASE_URL=prior.base;await provider.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
test("committing a forced extraction consumes only its refresh, including when processing is interrupted", async () => {
  config.allowPrivateNetworkFetch = true;
  const origin = await stub(() => new Reply(503, {}));
  const provider = await stub(hit => ("Response " + hit + ". An article with enough content. ").repeat(60));
  const key = process.env.JINA_API_KEY, base = process.env.JINA_BASE_URL;
  process.env.JINA_API_KEY = "test-key"; process.env.JINA_BASE_URL = provider.url;
  try {
    const {articleId} = await upsertMaterial({sourceId:SOURCE,url:origin.url+"/interrupt",title:"Refresh",via:"fetch",
      bodyHtml:"<p>Prior</p>",bodyText:"Prior",bodyStatus:"ok"});
    await queueProcessing(articleId,{refresh:true});
    const [expected] = await sql<{revision:number;refreshToken:string}[]>`SELECT revision,
      extract(epoch FROM body_refresh_requested_at)::text AS "refreshToken" FROM articles WHERE id=${articleId}`;
    assert.equal(await extractArticleBody(articleId,{force:true,expected:expected!}),"ok");
    assert.equal((await processArticle(articleId)).state,"ready");
    assert.equal(provider.hits(),1);
    const [saved] = await sql`SELECT revision,body_refresh_requested_at FROM articles WHERE id=${articleId}`;
    assert.equal(saved!.revision,expected!.revision+1);
    assert.equal(saved!.body_refresh_requested_at,null);
    await queueProcessing(articleId,{refresh:true});
    assert.equal(await extractArticleBody(articleId,{force:true,expected:expected!}),"skipped");
    assert.equal((await processArticle(articleId)).state,"ready");
    assert.equal(provider.hits(),2);
  } finally {
    if(key===undefined)delete process.env.JINA_API_KEY;else process.env.JINA_API_KEY=key;
    if(base===undefined)delete process.env.JINA_BASE_URL;else process.env.JINA_BASE_URL=base;
    await provider.close();await origin.close();
  }
});

test("Jina reuses an earlier day's unknown receipt, respects a spent window and identifies new refreshes", async () => {
  config.allowPrivateNetworkFetch = true;
  const provider = await stub(() => new Reply(503, {}));
  const page = await stub(() => new Reply(503, {}));
  const key = process.env.JINA_API_KEY, base = process.env.JINA_BASE_URL;
  process.env.JINA_API_KEY = "test-key";
  process.env.JINA_BASE_URL = provider.url;
  try {
    const url = page.url + "/legacy";
    const {articleId} = await upsertMaterial({sourceId: SOURCE, url, title: "Fallback", bodyStatus: "pending", via: "fetch"});
    const subject = "article:" + articleId;
    const old = logicalKeyFor({service:"jina",purpose:"body_fallback",subject,identity:{url,day:"2020-01-01",format:"markdown"}});
    const [older] = await sql`INSERT INTO receipts(logical_key,service,purpose,subject,status,request,created_at)
      VALUES(${old+"-older"},'jina','body_fallback',${subject},'unknown',${sql.json({url})},'2019-12-31') RETURNING id`;
    const [receipt] = await sql`INSERT INTO receipts(logical_key,service,purpose,subject,status,request,created_at)
      VALUES(${old},'jina','body_fallback',${subject},'unknown',${sql.json({url})},'2020-01-01') RETURNING id`;
    assert.equal((await processArticle(articleId)).state, "retrying");
    assert.equal(provider.hits(), 0);
    await queueProcessing(articleId, {refresh:true});
    assert.equal((await processArticle(articleId)).state, "retrying");
    assert.equal(provider.hits(), 0, "manual refresh cannot bypass a still unknown bill");
    await sql`UPDATE articles SET body_refresh_requested_at=NULL WHERE id=${articleId}`;
    await releaseReceipt(receipt!.id,{billed:false,note:"newer day verified"},"review");
    assert.equal((await processArticle(articleId)).state, "retrying");
    assert.equal(provider.hits(),0,"the older unresolved day still blocks billing");
    await releaseReceipt(older!.id,{billed:false,note:"older day verified"},"review");
    await processArticle(articleId);
    assert.equal(provider.hits(), 1);
    await queueProcessing(articleId, {refresh:true});
    await sql`UPDATE budgets SET per_minute=1 WHERE service='jina'`;
    const outcome = await processArticle(articleId);
    assert.ok(outcome.retryAt && outcome.retryAt.getTime() - Date.now() <= 60000);
    const [waiting] = await sql`SELECT processing_attempts,body_status FROM articles WHERE id=${articleId}`;
    assert.equal(waiting!.processing_attempts, 0);
    assert.equal(waiting!.body_status, "pending");
    await sql`UPDATE budgets SET per_minute=1000 WHERE service='jina'`;
    await processArticle(articleId);
    await processArticle(articleId);
    const rows = await sql`SELECT id FROM receipts WHERE subject=${subject} ORDER BY id`;
    assert.equal(rows.length, 3);
    assert.equal(rows[1]!.id, receipt!.id);
    assert.equal(provider.hits(), 3);
  } finally {
    if (key === undefined) delete process.env.JINA_API_KEY; else process.env.JINA_API_KEY = key;
    if (base === undefined) delete process.env.JINA_BASE_URL; else process.env.JINA_BASE_URL = base;
    await provider.close(); await page.close();
  }
});

for (const legacy of [false, true]) test(`an explicit retry replaces an unusable paid body on the first try (legacy=${legacy})`, async () => {
  config.allowPrivateNetworkFetch = true;
  const page = await stub(() => new Reply(503,{}));
  const provider = await stub((hit) => hit===1 ? "too short" : "A recovered full article. ".repeat(80));
  const key = process.env.JINA_API_KEY, base = process.env.JINA_BASE_URL;
  process.env.JINA_API_KEY = "test-key"; process.env.JINA_BASE_URL = provider.url;
  try {
    const {articleId} = await upsertMaterial({sourceId:SOURCE,url:page.url+"/short",title:"Unusable",via:"fetch"});
    for(let i=0;i<3;i++) await processArticle(articleId);
    assert.equal(provider.hits(),1);
    if (legacy) {
      const changed = await sql`UPDATE receipts SET request=request-'task',logical_key=${"legacy-"+articleId}
        WHERE service='jina' AND subject=${"article:"+articleId} AND status='received'`;
      assert.equal(changed.count,1);
    }
    await requeueFailed("全文暂未取得可靠正文");
    assert.equal((await processArticle(articleId)).state,"ready");
    assert.equal(provider.hits(),2);
  } finally {
    if (key === undefined) delete process.env.JINA_API_KEY; else process.env.JINA_API_KEY = key;
    if (base === undefined) delete process.env.JINA_BASE_URL; else process.env.JINA_BASE_URL = base;
    await page.close(); await provider.close();
  }
});

for (const legacy of [true, false]) test(`an explicit retry preserves a usable answer after a credential outage (legacy=${legacy})`, async () => {
  config.allowPrivateNetworkFetch = true;
  const page = await stub(() => new Reply(503, {}));
  const provider = await stub(hit => ("Paid answer " + hit + " with original technical content. ").repeat(40));
  const key = process.env.JINA_API_KEY, base = process.env.JINA_BASE_URL;
  process.env.JINA_API_KEY = "test-key"; process.env.JINA_BASE_URL = provider.url;
  try {
    const url = page.url + "/outage";
    const {articleId} = await upsertMaterial({sourceId:SOURCE, url, title:"Outage", via:"fetch"});
    const pageRead = await jinaRead(url, {subject:"article:"+articleId, purpose:"body_fallback", bodyTask:{revision:1, refresh:null}});
    if (legacy) await sql`UPDATE receipts SET request=request-'task', logical_key=${"legacy-"+articleId} WHERE id=${pageRead.receiptId}`;
    delete process.env.JINA_API_KEY;
    for (const state of ["retrying", "retrying", "failed"]) assert.equal((await processArticle(articleId)).state, state);
    process.env.JINA_API_KEY = "test-key";
    await requeueFailed(null);
    assert.equal((await processArticle(articleId)).state, "ready");
    assert.equal(provider.hits(), 1);
    const [row] = await sql`SELECT body_text FROM articles WHERE id=${articleId}`;
    assert.match(row!.body_text, /Paid answer 1/);
  } finally {
    if (key === undefined) delete process.env.JINA_API_KEY; else process.env.JINA_API_KEY = key;
    if (base === undefined) delete process.env.JINA_BASE_URL; else process.env.JINA_BASE_URL = base;
    await page.close(); await provider.close();
  }
});

test("a mixed retry batch checks the selected response, including long renderer errors", async () => {
  const ids = [];
  const valid = "The original full article. ".repeat(20);
  for (let i = 0; i < 10; i++) {
    const url = "https://example.org/" + T + "/batch-" + i;
    const {articleId} = await upsertMaterial({sourceId:SOURCE, url, title:"Batch " + i, via:"fetch"});
    ids.push(articleId);
    const subject = "article:" + articleId;
    const task = {revision:1, refresh:null};
    const key = logicalKeyFor({service:"jina", purpose:"body_fallback", identity:{url, format:"markdown", subject, task}});
    const text = i % 2 ? valid : "Warning: Target URL returned error 503\nMarkdown Content:\n" + valid;
    await sql`INSERT INTO receipts(logical_key,service,purpose,subject,status,request,response) VALUES
      (${key},'jina','body_fallback',${subject},'received',${sql.json({url,task})},${sql.json({text})}),
      (${"daily-"+articleId},'jina','body_fallback',${subject},'received',${sql.json({url})},${sql.json({text:"short"})})`;
  }
  await sql`UPDATE articles SET processing_state='failed', processing_error='batch' WHERE id IN ${sql(ids)}`;
  assert.equal((await requeueFailed("batch")).requeued, ids.length);
  const rows = await sql`SELECT id FROM articles WHERE id IN ${sql(ids)} AND body_refresh_requested_at IS NOT NULL`;
  assert.deepEqual(new Set(rows.map(row => row.id)), new Set(ids.filter((_, i) => i % 2 === 0)));
});

afterEach(async () => {
  await sql`DELETE FROM pgboss.job WHERE data->>'articleId' IN (SELECT id FROM articles WHERE source_id=${SOURCE})`;
});
after(async () => { await stopBoss(); await closeDb(); });

async function article(name: string) {
  return (await upsertMaterial({ sourceId: SOURCE, url: `https://example.org/${T}/${name}`, title: `AI model ${T} ${name}`,
    bodyStatus: "pending", via: "fetch", backfill: "test fixture", publishedAt: new Date() })).articleId;
}

/** Queues extraction jobs in the past so they can be fetched immediately, even if the VM clock steps back. */
const queuedMinuteAgo = () => sql`UPDATE pgboss.job SET start_after = start_after - interval '1 minute' WHERE name = ${QUEUES.extractBody} AND state = 'created'`;

test("the runs page retries only confirmed visible groups and counts all actionable receipts", async () => {
  await getBoss();
  await sql`INSERT INTO receipts (logical_key, service, purpose, status, created_at)
    SELECT 'scope-'||i,'jina','body_fallback','unknown', now()-interval '8 days' FROM generate_series(1,43) i`;
  await sql`INSERT INTO receipts (logical_key, service, purpose, status, request)
    VALUES ('with-backup','jina','body_fallback','unknown','{"fallbackReceiptId":123}')`;
  const old = await article("old");
  const fresh = await article("fresh");
  const other = await article("replacement");
  await sql`UPDATE articles SET processing_state='failed',processing_error='A',discovered_at=now()-interval '29 days'
    WHERE id IN (${fresh}, ${old})`;
  await sql`UPDATE articles SET discovered_at=now()-interval '31 days' WHERE id=${old}`;
  const overview = await runsOverview();
  assert.equal(overview.receipts.issues.length, 40);
  assert.equal(overview.receipts.awaiting, 43);
  assert.equal((await navCounts()).runs, 43);
  const groups = overview.errors.filter(g => g.error === "A");
  assert.equal(groups[0]?.n, 1);
  const retry = (group: string | null, groups: typeof overview.errors) =>
    requeueFailedArticles({ group, groups, reason: "verified" }, "scope");
  await assert.rejects(requeueFailedArticles({group:null,reason:"legacy"}, "scope"));
  await sql`UPDATE articles SET processing_state='failed',processing_error='A' WHERE id=${other}`;
  await assert.rejects(retry("A", groups), /列表已变化/);
  await sql`UPDATE articles SET processing_state='skipped' WHERE id=${fresh}`;
  await assert.rejects(retry(null, overview.errors), /列表已变化/);
  const one = await retry("A", (await runsOverview()).errors.filter(g => g.error === "A"));
  assert.equal(one.requeued, 1);
  assert.equal((await sql`SELECT processing_state FROM articles WHERE id=${old}`)[0]!.processing_state, "failed");
  for (let i=0; i<21; i++) {
    const id = await article("group-" + i);
    await sql`UPDATE articles SET processing_state='failed',processing_error=${"group-" + i} WHERE id=${id}`;
  }
  const visible = (await runsOverview()).errors;
  assert.equal(visible.length, 20);
  const result = await retry(null, visible);
  assert.equal(result.requeued, visible.reduce((sum,g) => sum+g.n, 0));
  assert.equal((await sql`SELECT 1 FROM articles WHERE processing_state='failed' AND processing_error LIKE 'group-%'`).length, 1);
  assert.equal((await sql`SELECT processing_state FROM articles WHERE id=${old}`)[0]!.processing_state, "failed");
  assert.equal((await sql`SELECT 1 FROM audit_log WHERE actor='scope'`).length, 2);
});

test("a failed audit rolls back the receipt release and the processing job", async () => {
  const id = await article("atomic");
  await sql`UPDATE articles SET processing_state='failed',processing_error='unknown receipt' WHERE id=${id}`;
  const [receipt] = await sql<{ id: number }[]>`INSERT INTO receipts (logical_key,service,purpose,subject,status)
    VALUES (${`atomic-${T}`},'jina','body_fallback',${`article:${id}@1`},'unknown') RETURNING id`;
  await sql.unsafe(`CREATE FUNCTION fail_release_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.actor = 'test-release-atomic' THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$`);
  await sql.unsafe("CREATE TRIGGER fail_release_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION fail_release_audit()");
  try {
    await assert.rejects(releaseReceipt(receipt!.id, { billed: false, note: "verified" }, "test-release-atomic"), /injected audit failure/);
  } finally {
    await sql.unsafe("DROP TRIGGER fail_release_audit ON audit_log");
    await sql.unsafe("DROP FUNCTION fail_release_audit()");
  }
  assert.equal((await sql`SELECT status FROM receipts WHERE id=${receipt!.id}`)[0]!.status, "unknown");
  assert.equal((await sql`SELECT processing_state FROM articles WHERE id=${id}`)[0]!.processing_state, "failed");
  assert.equal((await sql`SELECT 1 FROM pgboss.job WHERE data->>'articleId'=${id}`).length, 0);
  const released = await releaseReceipt(receipt!.id, { billed: false, note: "verified" }, "test");
  assert.equal(released?.requeued, true);
  assert.equal((await sql`SELECT 1 FROM audit_log WHERE subject=${`receipt:${receipt!.id}`} AND action='receipt.release'`).length, 1);
  const boss = await getBoss();
  await queuedMinuteAgo();
  const jobs = await boss.fetch(QUEUES.extractBody);
  for (const job of jobs) await boss.complete(QUEUES.extractBody, job.id);
});

test("an authorized recovery preserves unknown billing instead of claiming no charge", async () => {
  const id = await article("billing-unknown");
  await sql`UPDATE articles SET processing_state='failed',processing_error='unknown receipt' WHERE id=${id}`;
  const [receipt] = await sql<{ id: number }[]>`INSERT INTO receipts(logical_key,service,purpose,subject,status)
    VALUES(${`billing-unknown-${T}`},'jina','body_fallback',${`article:${id}@1`},'unknown') RETURNING id`;
  await sql`INSERT INTO receipt_attempts(receipt_id,service,attempt,status,error) VALUES(${receipt!.id},'jina',1,'unknown','request timed out')`;
  const result = await releaseReceipt(receipt!.id, { billed: null, note: "owner authorized recovery; billing remains unknown" }, "test");
  assert.equal(result?.requeued, true);
  const [record] = await sql`SELECT error FROM receipts WHERE id=${receipt!.id}`;
  assert.match(record!.error, /计费未知/);
  assert.doesNotMatch(record!.error, /供应商未计费/);
  const [logged] = await sql`SELECT after FROM audit_log WHERE action='receipt.release' AND subject=${`receipt:${receipt!.id}`}`;
  assert.equal(logged!.after.billed, null);
});

test("body refresh retains the last good body on failure and rejects a late result after revision or withdrawal",async()=>{
  await getBoss();
  config.allowPrivateNetworkFetch=true;
  await sql`UPDATE sources SET site_fulltext=true WHERE id=${SOURCE}`;
  let held=false;let asked=gate<void>(),release=gate<void>();
  const content="An exact technical explanation with code, tables and article details. ".repeat(30);
  const server=createServer(async(_req,res)=>{if(held){asked.open();await release.promise;}res.setHeader("Content-Type","text/html");res.end(held?`<html><body><article><h1>Fetched version</h1><p>${content}</p></article></body></html>`:"<html><body>sign in</body></html>");});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  try {
    const url=`http://127.0.0.1:${(server.address() as {port:number}).port}/article`;
    const input={sourceId:SOURCE,url,title:"Last good version",bodyText:"Last good body",bodyHtml:"<p>Last good body</p>",bodyStatus:"ok" as const,via:"fetch" as const};
    const {articleId}=await upsertMaterial(input);
    assert.equal(await canReadArticleBody(articleId),true);
    assert.equal(await extractArticleBody(articleId,{force:true,paidFallback:false}),"unconfirmed");
    assert.equal((await sql`SELECT body_html FROM articles WHERE id=${articleId}`)[0]!.body_html,"<p>Last good body</p>");
    held=true;
    let pending=extractArticleBody(articleId,{force:true,paidFallback:false});
    await asked.promise;
    await upsertMaterial({...input,title:"New current version",bodyText:"Current good body",bodyHtml:"<p>Current good body</p>"});
    release.open();assert.equal(await pending,"skipped");
    assert.equal((await sql`SELECT body_html FROM articles WHERE id=${articleId}`)[0]!.body_html,"<p>Current good body</p>");
    asked=gate<void>();release=gate<void>();pending=extractArticleBody(articleId,{force:true,paidFallback:false});
    await asked.promise;
    await setVisibility(articleId,{visibility:"withdrawn",version:0,reason:"permanent withdrawal"},"test");
    release.open();await pending;
    assert.equal(await canReadArticleBody(articleId),false);
    await upsertMaterial({...input,title:"Recaptured title"});
    assert.equal(await canReadArticleBody(articleId),false);
  }finally{release.open();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
