import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { closeDb, sql } from "@agidawn/backend/db";
import { upsertMaterial } from "@agidawn/backend/content/materials";
import { installModules } from "@agidawn/backend/modules";
import { SERVER_MODULES } from "@agidawn/site/modules/server";
import { audit, safeJson } from "../scripts/content-audit.ts";
import { auditOptions } from "../scripts/content-audit-sample.ts";

after(closeDb);

test("the CLI selects only permitted recent articles and current translations, and rechecks every read", async () => {
  const { from } = auditOptions([]);
  const source = "audit-source";
  await sql`INSERT INTO sources(id,name,kind,site_fulltext,config)
    VALUES (${source},'Public source','rss',true,'{"feedUrl":"https://example.org/rss?secret=not-exported"}')`;
  const body = "<p>Only the public source is eligible for inspection in this example.</p><pre><code>let code = 1</code></pre>";
  const add = async (name: string, discoveredAt = from) => {
    const { articleId } = await upsertMaterial({ sourceId: source, title: name, url: "https://example.org/" + name, via: "fetch",
      bodyStatus: "ok", bodyHtml: body, bodyText: "Public content ".repeat(30), discoveredAt });
    return articleId;
  };
  const current = await add("current"), stale = await add("stale");
  await add("old", new Date(+from - 1000));
  const summary = await add("summary-only"), withdrawn = await add("withdrawn");
  await sql`INSERT INTO editorial_overrides(article_id,visibility,reason,version,updated_by) VALUES
    (${summary},'summary-only','fixture',1,'test'),(${withdrawn},'withdrawn','fixture',1,'test')`;
  await sql`INSERT INTO reader_notes(article_id,text) VALUES (${current},'not-exported-private-note')`;
  await sql`INSERT INTO reader_translations(article_id,body_revision,source_html,body_html,complete,status)
    SELECT id,body_revision,body_html,'<p>公开译文</p><pre><code>let code = 1</code></pre>',false,'partial'
    FROM articles WHERE id IN (${current},${stale})`;
  await sql`UPDATE reader_translations SET source_html='stale',body_html='<p>not-exported-obsolete</p>' WHERE article_id=${stale}`;
  await sql`INSERT INTO reader_metadata_translations(article_id,source_title,title,status)
    VALUES(${current},'current','公开标题','translated')`;
  const runCli = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ["scripts/content-audit.ts", ...args],
    { encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } }));
  const index = runCli();
  assert.deepEqual(index.selected, { articles: 2, translations: 1 });
  assert.equal(index.samples[0].id, current);
  assert.equal(index.samples[0].reviewTranslation, true);
  assert.equal(index.samples[0].translation, "partial");
  assert.ok(index.samples[0].reasons.some((r: string) => r.includes("代码")));
  assert.equal(index.samples[1].translation, null);
  assert.doesNotMatch(JSON.stringify(index), /not-exported|the public source|公开译文/);
  const detail = runCli("--id", current);
  assert.equal(detail.url, "https://example.org/current");
  assert.equal(detail.translatedTitle, "公开标题");
  assert.match(detail.original[0].text, /Only the public source/);
  assert.equal(detail.translated[0].text, "公开译文");
  assert.equal(detail.comparison.status, "unknown");
  assert.doesNotMatch(JSON.stringify(detail), /not-exported|body_html|<pre>/);

  installModules(SERVER_MODULES);
  await assert.rejects(audit(["--id", summary]), /公开样本/);
  await assert.rejects(audit(["--id", withdrawn]), /公开样本/);
  await sql`UPDATE reader_translations SET body_revision=body_revision+1 WHERE article_id=${current}`;
  assert.doesNotMatch(safeJson(await audit(["--id", current])), /公开译文|公开标题/);
  const site = createServer(async (_req, response) => {
    await sql`UPDATE sources SET site_fulltext=false WHERE id=${source}`;
    response.writeHead(404, { "content-type": "text/html" });
    response.end();
  });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  try {
    const port = (site.address() as { port: number }).port;
    await assert.rejects(audit(["--id", current, "--site", "http://127.0.0.1:" + port]), /公开样本/);
  } finally { site.close(); }
  await assert.rejects(audit(["--id", current]), /公开样本/);
  const none = await audit([]);
  assert.ok("samples" in none && none.samples.length === 0);
  await sql`UPDATE sources SET site_fulltext=true,participation_mode='isolated' WHERE id=${source}`;
  await assert.rejects(audit(["--id", current]), /公开样本/);
  const [views] = await sql`SELECT count(*) AS n FROM article_engagement`;
  assert.equal(views!.n, 0);
});
