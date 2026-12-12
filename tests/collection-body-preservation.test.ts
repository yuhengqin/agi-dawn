// Metadata recovery must not replace an already confirmed article body with another rendering of
// the page; the same free detail response can still supply a body when none was confirmed before.
import { gate, tag } from "./setup.ts";
import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { config } from "@agidawn/backend/config";
import { sql, closeDb } from "@agidawn/backend/db";
import { upsertMaterial } from "@agidawn/backend/content/materials";
import { collectSource } from "@agidawn/backend/sources/collect";
import { processArticle } from "@agidawn/backend/jobs/content";
import { stopBoss } from "@agidawn/backend/jobs/queue";

const T = tag();
const original = "The publisher already supplied this confirmed body, which must remain unchanged. ".repeat(6).trim();
const alternate = "A later page rendering supplies different readable text while exposing its publication metadata. ".repeat(6).trim();
const publishedAt = new Date(Date.now() - 3600000);
const entered=gate(),release=gate();
let requests=0;
const server = http.createServer(async (req, res) => {
  res.setHeader("content-type", "text/html");
  if(req.url==="/race-listing")return res.end('<ul><li><a href="/race">Earlier title</a></li></ul>');
  if(req.url==="/race"){
    const first=++requests===1;
    if(first){entered.open();await release.promise;}
    return res.end(`<html><head><title>Article</title></head><body><article><h1>Earlier title</h1><p>${first?alternate:original}</p></article></body></html>`);
  }
  if(req.url==="/quality-listing")return res.end('<ul><li><a href="/quality-article">Quality article</a></li></ul>');
  if(req.url==="/quality-article")return res.end(`<html><head><title>Quality article</title><meta name="author" content="May Lin"></head><body><article><h1>Quality article</h1><p>${original}</p><figure><svg class="site-chart"><style>text{fill:var(--ink)}</style><text>Chart</text></svg></figure></article></body></html>`);
  if (req.url === "/listing") return res.end(`<ul><li><a href="/complete">Complete article</a></li><li><a href="/pending">Pending article</a></li></ul>`);
  const title = req.url === "/complete" ? "Complete article" : "Pending article";
  res.end(`<html><head><title>${title}</title><meta property="article:published_time" content="${publishedAt.toISOString()}"></head><body><article><h1>${title}</h1><p>${alternate}</p></article></body></html>`);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
config.allowPrivateNetworkFetch = true;
after(async () => { server.closeAllConnections();await new Promise<void>(resolve => server.close(() => resolve())); await stopBoss(); await closeDb(); });

test("publication metadata recovery keeps a confirmed body and only fills an unconfirmed body", async () => {
  const sourceId = `body-preservation-${T}`;
  await sql`INSERT INTO sources(id,name,kind,config,tier,participation_mode,cursor) VALUES (${sourceId},'Body preservation','web_list',${sql.json({ url: base + "/listing", itemSelector: "li", titleSelector: "a", detail: { maxFetches: 10 } })},'T1','editorial',${sql.json({ initializedAt: new Date().toISOString() })})`;
  const complete = await upsertMaterial({ sourceId, url: base + "/complete", title: "Complete article", bodyText: original, bodyHtml: `<p>${original}</p>`, bodyStatus: "ok", via: "fetch" });
  const pending = await upsertMaterial({ sourceId, url: base + "/pending", title: "Pending article", bodyStatus: "pending", via: "fetch" });
  assert.equal((await collectSource(sourceId)).status, "ok");
  const [confirmed] = await sql`SELECT body_text,body_html,body_status,published_at FROM articles WHERE id=${complete.articleId}`;
  assert.equal(confirmed!.body_text, original);
  assert.equal(confirmed!.body_html, `<p>${original}</p>`);
  assert.equal(confirmed!.body_status, "ok");
  assert.equal(confirmed!.published_at.toISOString(), publishedAt.toISOString());
  const [filled] = await sql`SELECT body_text,body_status,published_at FROM articles WHERE id=${pending.articleId}`;
  assert.ok(filled!.body_text.includes(alternate));
  assert.equal(filled!.body_status, "ok");
  assert.equal(filled!.published_at.toISOString(), publishedAt.toISOString());
});

test("a detail request started before extraction cannot replace the newer title, body or detail marker",async()=>{
  const sourceId="race-"+T;
  await sql`INSERT INTO sources(id,name,kind,config,tier,participation_mode,cursor)
    VALUES(${sourceId},'race','web_list',${sql.json({url:base+"/race-listing",itemSelector:"li",titleSelector:"a",detail:{maxFetches:1}})},
    'T1','editorial',${sql.json({initializedAt:new Date().toISOString()})})`;
  const {articleId}=await upsertMaterial({sourceId,url:base+"/race",title:"Current title",bodyStatus:"pending",via:"fetch"});
  const old=collectSource(sourceId);
  await Promise.race([entered.promise,old.then(()=>assert.fail("expected a detail request"))]);
  const fresh=await processArticle(articleId).finally(()=>release.open());
  const result=await old;
  assert.equal(fresh.state,"ready");
  const [row]=await sql`SELECT revision,title,body_text,raw->'collectionDetail' AS marker FROM articles WHERE id=${articleId}`;
  assert.equal(row!.revision,2);
  assert.equal(row!.title,"Current title");
  assert.ok(row!.body_text.includes(original));
  assert.equal(row!.marker,null);
  assert.equal(result.revised,0);
});

test("a reused detail response keeps its author and partial-body evidence",async()=>{
  const sourceId=`quality-preservation-${T}`;
  await sql`INSERT INTO sources(id,name,kind,config,tier,participation_mode) VALUES (${sourceId},'Quality','web_list',${sql.json({url:base+'/quality-listing',itemSelector:'li',detail:{maxFetches:1}})},'T1','editorial')`;
  assert.equal((await collectSource(sourceId)).created,1);
  const [row]=await sql`SELECT author,body_quality,body_issues FROM articles WHERE source_id=${sourceId}`;
  assert.equal(row!.author,'May Lin');
  assert.equal(row!.body_quality,'partial');
  assert.ok(row!.body_issues.some((issue:{kind:string})=>issue.kind==='missing-figure'));
});
