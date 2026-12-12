import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import dns from "node:dns/promises";
import tls from "node:tls";
import { createRequire, syncBuiltinESMExports } from "node:module";
import type { Agent as HttpAgent, Dispatcher, MockPool } from "undici";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { auditOptions, chooseSamples, publisherUrl, type Candidate } from "../scripts/content-audit-sample.ts";
import { blocks, compareReference, localClues, translationClues } from "../scripts/content-audit-blocks.ts";
import { comparePages } from "../scripts/content-audit-pages.ts";
import { safeJson } from "../scripts/content-audit.ts";

const week = (w: number) => auditOptions(["--week", "2026-W" + w]);
const candidates: Candidate[] = Array.from({ length: 36 }, (_, i) => ({
  id: String(i), source: "blog-" + i % 5, abnormal: i === 1, complex: i === 2,
  translation: i === 3 ? "partial" : i % 2 ? "complete" : null,
}));

test("sampling is deterministic, rotates by Beijing week, prefers risks, and shares its translation quota", () => {
  const run = chooseSamples(candidates, week(40));
  assert.deepEqual(run, chooseSamples(candidates.toReversed(), week(40)));
  const ids = (items: typeof run) => items.map(i => i.article.id).sort();
  assert.notDeepEqual(ids(run), ids(chooseSamples(candidates, week(41))));
  assert.equal(new Set(ids(run)).size, 10);
  assert.equal(run.filter(i => i.reviewTranslation).length, 4);
  assert.equal(new Set(run.map(i => i.article.source)).size, 5);
  assert.ok(run.filter(i => i.reviewTranslation).every(i => i.article.translation));
  for (const id of ["1", "2", "3"]) assert.ok(ids(run).includes(id));
  assert.equal(chooseSamples(candidates.slice(0, 2), week(40)).length, 2);
  assert.equal(auditOptions([], new Date("2026-12-06T16:00Z")).week, "2026-W50");
  assert.equal(+week(40).until - +week(40).from, 28 * 86400000);
  for (const args of [["--limit", "13"], ["--translations", "6"], ["--week", "2026-W00"],
    ["--site", "http://127.0.0.1:3000"], ["--id", "../bad"], ["--id", "a", "--site", "https://example.org"],
    ["--id", "a", "--live"], ["--id", "a", "--live", "--reference", "a.html"]]) assert.throws(() => auditOptions(args));
});

const url = "https://example.org/post";
const storedAt = new Date("2025-01-01T00:00:00Z");
const first = "<p>Compare these two approaches to collecting samples.</p>";
const middle = "<p>This is an important constraint on the experiment.</p>";
const last = "<p>This is the conclusion reached after careful analysis.</p>";
const illustration = '<img alt="trend" src="/chart.jpg?signature=do-not-export">';
const code = "<pre><code>run()\n  return 1;</code></pre>";
const table = "<table><tr><th>Test</th><td>42</td></tr></table>";
const describe = (html: string) => blocks(html, url);

test("independent missing paragraphs, order, tail, media, table values and contamination are leads only", () => {
  const before = describe(first + middle + illustration + code + table + last);
  const after = describe(middle + first + table.replace("42", "41") + "<p>Subscribe</p>");
  const result = compareReference(before, after, storedAt, null);
  assert.equal(result.status, "review");
  assert.deepEqual(result.tail, [6]);
  assert.deepEqual(result.extra, [4]);
  assert.deepEqual(result.reordered, [{ reference: 2, original: 1 }]);
  assert.deepEqual(result.technical.map(t => t.kind), ["image", "code", "table"]);
  assert.deepEqual(localClues(after).controls, [4]);
  assert.deepEqual(compareReference(describe(first + middle + last), describe(first + last), storedAt, null).missing, [2]);
  assert.equal(compareReference(before, after, storedAt, new Date("2025-02-01")).status, "source-updated");
  assert.equal(compareReference(before, describe("<p>Sign in</p>"), storedAt, null).status, "unknown");
  assert.equal(compareReference(before, before, storedAt, null).status, "no-difference-found");
  assert.deepEqual(compareReference(describe(first + last + last), describe(first + last), storedAt, null).missing, [3]);
  const truncated = describe("<p>Compare these two approaches to collecting…</p>");
  assert.deepEqual(compareReference(before, truncated, storedAt, null).cutAt, { reference: 1, original: 1 });
  assert.equal(localClues(describe("<p>A preview…</p>")).openEnding, true);
});

test("a shared paragraph cannot account for a second occurrence of a substring, but adjacent splits are equivalent", () => {
  const anchor = "<p>The default is disabled for all users.</p>";
  const compare = (left: string, right: string) => compareReference(describe(left), describe(right), storedAt, null);
  const lost = compare(anchor + "<p>disabled</p>", anchor);
  assert.equal(lost.status, "review");
  assert.deepEqual(lost.missing, [2]);
  assert.deepEqual(lost.tail, [2]);
  assert.deepEqual(compare(anchor, anchor + "<p>disabled</p>").extra, [2]);
  assert.deepEqual(compare(anchor + "<p>disabled</p><p>disabled</p>", anchor + "<p>disabled</p>").missing, [3]);
  const split = "<p>The default is</p><p>disabled for all users.</p>";
  for (const [a, b] of [[first + split + last, first + anchor + last], [first + anchor, first + split]] as const) {
    const result = compare(a, b);
    assert.equal(result.status, "no-difference-found");
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.extra, []);
  }
  assert.equal(compare(first + split + "<p>disabled</p>" + last, first + anchor + last).status, "review");
  const prefix = "The default is disabled for all users on this public channel";
  const longer = "<p>" + prefix + " unless granted access.</p>";
  const end = "<p>" + prefix + "</p>";
  const unchanged = compare(longer + end, longer + end);
  assert.equal(unchanged.status, "no-difference-found");
  assert.equal(unchanged.cutAt, null);
  assert.equal(compare(longer + middle + end, longer + end).cutAt, null);
  assert.deepEqual(compare(first + longer, first + end).cutAt, { reference: 2, original: 2 });
});

test("standalone media, captions and media in table cells survive the audit without revealing resource addresses", () => {
  const video = '<video controls><source src="/sample.mp4?secret=hidden"></video>';
  const audio = '<audio src="/speech.ogg?secret=hidden"></audio>';
  const caption = "<caption>Notes</caption>";
  for (const [full, reduced, kind] of [
    [video, "", "video"], [audio, "", "audio"], [video, video.replace("sample", "other"), "video"],
    [table.replace("<tr>", caption + "<tr>"), table, "caption"],
    [table.replace("42", "42" + illustration), table, "image"],
    [table.replace("42", "42" + video), table, "video"],
  ] as const) {
    const before = describe(first + full), after = describe(first + reduced);
    const lost = compareReference(before, after, storedAt, null);
    assert.equal(lost.status, "review", kind);
    assert.ok(lost.missing.some(n => before[n - 1]!.kind === kind) || lost.technical.some(d => d.kind === kind), kind);
    assert.equal(compareReference(before, before, storedAt, null).status, "no-difference-found");
    assert.doesNotMatch(safeJson(before), /secret|sample\.mp4|speech\.ogg|chart\.jpg|do-not-export/);
  }
});

test("block evidence keeps structure and translation positions without executing or leaking markup", () => {
  for (const target of ["http://example.org", "https://example.org/?token=test", "https://127.0.0.1/", "https://r.jina.ai/page",
    "https://user:pass@example.org/secret", "https://intranet.local/x", "javascript:void(0)"]) {
    assert.equal(publisherUrl(target, target), null);
  }
  assert.equal(publisherUrl(url, "https://other.org/feed"), null);
  const text = describe('<ul><li>Outer<ul><li>Inner</li></ul></li></ul>' + illustration + code + table
    + '<script>do-not-export()</script><p hidden>do-not-export</p><p>&lt;img&gt;\u202e</p>');
  assert.deepEqual(text.map(b => b.text), ["Outer", "Inner", "trend", "run()\n  return 1;", "Test\t42", "<img>\u202e"]);
  assert.doesNotMatch(safeJson(text), /do-not-export|<img>|\u202e/);
  const source = describe(first + "<p>Cost is $45.</p>" + code);
  const translated = describe("<p>比较这两种采样方式。</p><p>费用为 $49。</p>" + code.replace("1", "2"));
  const result = translationClues(source, translated);
  assert.deepEqual(result.clues.map(c => c.n), [2, 3]);
  assert.deepEqual(translationClues(source.slice(1), translated), { aligned: false, clues: [] });
});

test("the read-only audit distinguishes factual conflicts from contextual review and resets context at headings", () => {
  const source = describe("<h2>Event time in streaming</h2><p>Advance the watermark.</p>" +
    "<p>The client must not spend $40.</p><h2>Images</h2><p>Keep the watermark.</p>");
  const translated = describe("<h2>流处理中的事件时间</h2><p>推进水印。</p>" +
    "<p>客户端必须花费 45 美元。</p><h2>图像</h2><p>保留水印。</p>");
  const result = translationClues(source, translated);
  assert.deepEqual(result.clues.map(c => [c.n, c.kind, c.level]), [
    [2, "term", "review"], [3, "scale", "retry"], [3, "negation", "review"],
  ]);
  assert.ok(result.clues.every(c => c.reason && !("source" in c) && !("translation" in c)));
});

test("Playwright reads independent offline DOM, ignores controls and hidden variants and cannot follow subresources", async t => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.method + " " + req.url);
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<a class="article-original-link" href="${url}">打开原文</a>
      <div class="article-prose">${first}${last}</div><script>fetch('/view',{method:'POST'})</script>`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const trap = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const reference = path.join(tmpdir(), "independent.html");
  await writeFile(reference, `<meta property="article:modified_time" content="2025-04-01T03:00:00Z">
    <article><nav>do-not-export</nav>${first}<p style="display:none">do-not-export</p>${middle}${last}
    <script>fetch("${trap}/fetch")</script><img src="${trap}/image"><iframe src="${trap}/frame"></iframe></article>`);
  const detail = { url, original: first + last, translated: null, storedAt, path: "/items/public" };
  const result = await comparePages(detail, { reference, site: trap });
  assert.equal(result.status, "source-updated");
  assert.ok("missing" in result);
  assert.deepEqual(result.missing, [2]);
  assert.equal(result.site?.sameText, true);
  assert.doesNotMatch(safeJson(result), /do-not-export|127\.0\.0\.1/);
  await writeFile(reference, "<title>Access denied</title><article>" + first + "</article>");
  const denied = await comparePages(detail, { reference });
  assert.equal(denied.status, "unknown");
  assert.ok("stage" in denied && denied.stage === "publisher-dom");
  assert.deepEqual(requests, ["GET /items/public"]);
});

test("a live comparison validates each hop before dispatch, including intermediate redirects", async t => {
  const site = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<a class="article-original-link" href="${url}">Original</a><div class="article-prose">${first}</div>`);
  });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const local = "http://127.0.0.1:" + (site.address() as { port: number }).port;
  const { Agent, MockAgent } = createRequire(new URL("../packages/backend/package.json", import.meta.url))("undici") as typeof import("undici");
  const network = new MockAgent();
  network.disableNetConnect();
  const origin = network.get<MockPool>("https://example.org");
  const sent: string[] = [];
  t.mock.method(tls, "connect", () => { throw new Error("unexpected TLS connection"); });
  t.mock.method(dns, "lookup", async () => [{ address: "93.184.216.34", family: 4 }]);
  syncBuiltinESMExports();
  const real = Agent.prototype.dispatch;
  t.mock.method(Agent.prototype, "dispatch", function(this: HttpAgent, opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) {
    if (String(opts.origin) === local) return real.call(this, opts, handler);
    sent.push(opts.path);
    return origin.dispatch(opts, handler);
  });
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    site.close();
    await network.close();
  });
  const detail = { url, original: first, translated: null, storedAt, path: "/items/public" };
  const compare = () => comparePages(detail, { site: local, live: true });
  origin.intercept({ path: "/article" }).reply(200, "<article>" + first + "</article>",
    { headers: { "content-type": "text/html" } }).persist();
  origin.intercept({ path: "/moved" }).reply(301, "", { headers: { location: "/article" } });
  origin.intercept({ path: "/post" }).reply(302, "", { headers: { location: "/moved" } });
  const ok = await compare();
  assert.equal(ok.status, "no-difference-found", JSON.stringify({ ok, sent }));
  assert.deepEqual(sent, ["/post", "/moved", "/article"]);
  for (const target of ["/login?next=/post", "/sign-in", "/lo%67in", "/ordinary?x=1", "/article#part",
    "https://user:fake@example.org/article", "https://elsewhere.example.org/article", "http://example.org/article"]) {
    sent.length = 0;
    origin.intercept({ path: "/post" }).reply(302, "", { headers: { location: target } });
    origin.intercept({ path: new URL(target, url).pathname + new URL(target, url).search }).reply(302, "", { headers: { location: "/article" } });
    const result = await compare();
    assert.deepEqual(sent, ["/post"], target);
    assert.equal(result.status, "unknown", target);
    assert.ok("stage" in result && result.stage === "publisher");
    assert.doesNotMatch(safeJson(result), /next=|x=1|user:fake/);
  }
});
