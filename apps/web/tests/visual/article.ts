import { passageBodyKey } from "@agidawn/contracts/passage-key";
import { expect, type Page } from "@playwright/test";
import { renderToString } from "katex";
import { fakeApi, FIXTURE_AT, itemDetail, startWebServer, visit } from "../web-server.ts";

export const wide = { width: 1440, height: 900 };
export const compact = { width: 1024, height: 800 };
const id = "batch-latency";
const quote = "把一次请求拆成排队和执行两个阶段";
export const note = "下次测量时，分开记录这两段时间。";
const parallel = [
  { block: 0, original: "Separate queue time from execution time. A faster batch can still mean a longer wait for the first request." },
  { block: 1, original: "Replay the same arrivals with two batch sizes. Keep the input length and worker count fixed." },
];
const outline = [
  { id: "measure", level: 2, text: "记录每次请求的等待时间" },
  { id: "compare", level: 2, text: "比较两组样本" },
  { id: "limit", level: 2, text: "给等待时间设上限" },
];
const heading = (index: number) => `<h2 id="${outline[index].id}">${outline[index].text}</h2>`;
const formula = renderToString(String.raw`\bar{w} = \frac{1}{n}\sum_{i=1}^{n}(t_{i,\mathrm{start}} - t_{i,\mathrm{arrival}})`, {
  displayMode: true, output: "html",
});
const samples = [
  { size: 4, times: [15, 10, 8, 0, 12, 10, 6, 0, 14, 12, 6, 0] },
  { size: 6, times: [25, 20, 18, 10, 2, 0, 28, 22, 20, 18, 12, 0] },
];
const html = [
  `<p>${quote}，就能看出批处理的代价。一次处理更多请求，排在最前面的请求却可能等得更久。</p>`,
  "<p>我们按同一份到达记录回放两次，只改变批次大小。输入长度和工作线程数保持不变。</p>",
  heading(0),
  "<p>记录请求到达和开始执行的时刻，用两者之差计算平均等待时间。下面的示例以毫秒为单位。</p>",
  `<pre data-language="javascript"><code>function meanWait(requests) {
  const waits = requests.map(({ arrival, start }) =&gt; start - arrival);
  const total = waits.reduce((sum, wait) =&gt; sum + wait, 0);
  console.log("Queue statistics for the current batch", { sampleCount: requests.length, totalWaitMs: total, meanWaitMs: total / requests.length });
  return total / requests.length;
}</code></pre>`,
  `<span data-reader-math="katex" role="img" aria-label="数学公式">${formula}</span>`,
  heading(1),
  "<p>每列对应一次请求，横向滚动可查看整批样本。第二组的等待时间波动更大。</p>",
  `<table><thead><tr><th>批次大小</th>${samples[0].times.map((_, i) => `<th>#${i + 1}</th>`).join("")}</tr></thead><tbody>`,
  ...samples.map(({ size, times }) => `<tr><th>${size}</th>${times.map(time => `<td>${time}</td>`).join("")}</tr>`),
  "</tbody></table>",
  heading(2),
  "<p>请求稀少时，先到的请求很难等到一整个批次。可以让最早到达的请求启动倒计时，时间一到就处理当前队列。</p>",
  "<blockquote>同时记录吞吐量和等待时间的分布，才能看清哪些请求从批处理中获益。</blockquote>",
].join("");

const article = itemDetail({
  id, title: "批处理如何影响请求延迟？", source: { id: "lab", name: "系统实验室" }, author: "实验小组",
  intro: "用两组请求回放，观察批次大小对等待时间的影响。", category: "engineering",
  topics: [{ slug: "inference", name: "推理优化" }], engagement: { views: 128, likes: 7 }, readingMinutes: 4,
  body: { html, outline, parallel, language: "translation", contentLanguage: "zh", complete: true, readingMinutes: 4 },
  related: [
    "怎样读取延迟分布图", "用小样本测量服务吞吐量", "缓存命中率上升，为什么高峰期的请求仍然会超时？",
    "跟踪一次异步调用", "动态批处理的调度策略", "在不同负载下重放请求",
  ].map((title, index) => ({
    id: `related-${index}`, title, source: "工程手记", publishedAt: index === 2 ? null : FIXTURE_AT,
    discoveredAt: FIXTURE_AT, readingMinutes: index + 3, rankGroup: 1,
  })),
});

export function startArticleWeb() {
  const owner = `/api/admin/reader/articles/${id}`;
  const engagement = { id, ...article.engagement, liked: false };
  return startWebServer(fakeApi((url, res, req) => {
    const path = url.pathname;
    if (path === "/api/site/categories") return { items: [{ id: "engineering", name: "工程实践" }, { id: "research", name: "研究" }] };
    if (path === `/api/site/items/${id}`) return article;
    if (path === "/api/site/engagement") return { items: [engagement] };
    if (path === `/api/site/items/${id}/view`) return engagement;
    if (!path.startsWith("/api/admin/")) return;
    if (!req.headers.cookie?.includes("testowner=1")) { res.statusCode = 401; return {}; }
    if (path === "/api/admin/me") return { name: "Owner", csrf: "fixture" };
    if (path === "/api/admin/reader/read-status") return { read: [] };
    if (path === owner) return {
      state: { articleId: id, starred: false, status: "reading", version: 1, updatedAt: FIXTURE_AT },
      note: { articleId: id, text: "", version: 0, updatedAt: null },
    };
    if (path === owner + "/annotations") return { items: [{
      id: "sample", bodyKey: passageBodyKey(article.body), start: 0, end: quote.length, quote, color: "blue", note, version: 1,
    }] };
  }));
}

export async function openArticle(page: Page, origin: string, reader: "guest" | "owner") {
  if (reader === "owner") await page.context().addCookies([{ name: "testowner", value: "1", url: origin }]);
  await visit(page, `${origin}/items/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: article.title })).toBeVisible();
  await expect(page.getByRole("button", { name: "点赞", exact: true })).toBeEnabled();
  if (reader === "owner") {
    await expect(page.getByRole("button", { name: /查看选区笔记/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "删除文章", exact: true })).toBeVisible();
  }
  const body = page.getByRole("region", { name: "文章正文" });
  await expect(body.locator("pre code span").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return body;
}

export async function showBilingual(page: Page) {
  await page.getByRole("button", { name: "逐段对照", exact: true }).press("Enter");
  for (const line of parallel) await expect(page.getByText(line.original, { exact: true })).toBeVisible();
}

export async function showExamples(page: Page) {
  await page.getByRole("heading", { name: outline[0].text }).evaluate(el => el.scrollIntoView({ block: "start" }));
  await expect(page.getByRole("img", { name: "数学公式" })).toBeInViewport();
  await expect(page.getByRole("table")).toBeInViewport();
}

export async function showRecommendations(page: Page) {
  const list = page.getByRole("region", { name: "推荐阅读" });
  await list.evaluate(el => el.scrollIntoView({ block: "center" }));
  await expect(list.getByRole("listitem")).toHaveCount(5);
  await expect(list.getByRole("button", { name: /更多推荐/ })).toBeInViewport();
  return list;
}
