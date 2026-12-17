import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Locator, Page } from "@playwright/test";
import { chromium, expect } from "./browser.ts";
import type { WebServer } from "./web-server.ts";
import { compact, openArticle, showBilingual, showExamples, showRecommendations, startArticleWeb, wide } from "./visual/article.ts";

let web: WebServer;
let browser: Browser;
before(async () => {
  web = await startArticleWeb();
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); await web?.stop(); });

async function bounds(locator: Locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate(el => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { left, right, top, bottom };
  });
}

async function checkColumn(page: Page, body: Locator) {
  const column = await bounds(body);
  const tools = await bounds(page.getByRole("button", { name: "主题切换" }));
  assert.ok(column.left >= 0 && column.right <= tools.left, "浮动工具不应遮挡正文");
  assert.ok(tools.right <= page.viewportSize()!.width, "浮动工具越出窗口");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, `页面横向溢出 ${overflow}px`);
  return column;
}

async function checkLocalScroll(locator: Locator) {
  const { overflow, distance } = await locator.evaluate(el => {
    el.scrollLeft = el.scrollWidth;
    const distance = el.scrollLeft;
    el.scrollLeft = 0;
    return { overflow: getComputedStyle(el).overflowX, distance };
  });
  assert.ok(["auto", "scroll"].includes(overflow) && distance > 0, `${locator} 应能单独横向滚动，实际为 ${overflow}，可滚动 ${distance}px`);
}

for (const viewport of [wide, compact]) test(`桌面阅读布局 · ${viewport.width}px · 内容边界与专注模式`, async () => {
  const context = await browser.newContext({ viewport, colorScheme: "light", reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    const body = await openArticle(page, web.origin, "owner");
    const column = await checkColumn(page, body);
    const nav = page.getByRole("navigation", { name: "主导航" });
    assert.ok((await bounds(nav)).right <= column.left, "侧栏遮挡正文");
    if (viewport === wide) {
      const outline = await bounds(page.getByRole("navigation", { name: "本文目录", exact: true }));
      assert.ok(column.right <= outline.left, "目录遮挡正文");
    }
    const marker = body.getByRole("button", { name: /查看选区笔记/ });
    await expect(marker).toBeInViewport();
    const overlaps = await marker.evaluate(button => {
      const box = button.getBoundingClientRect();
      const card = button.closest(".article-reading-column")!.getBoundingClientRect();
      if (box.right > card.right + 1) return true;
      const p = button.closest(".article-reading-body")!.querySelector("p")!;
      const text = new Range();
      text.selectNodeContents(p.firstChild!);
      return [...text.getClientRects()].some(r => r.bottom > box.top && r.top < box.bottom && r.right > box.left && r.left < box.right);
    });
    assert.equal(overlaps, false, "笔记按钮遮挡文字或越出阅读列");

    await showBilingual(page);
    const paragraphs = body.locator("p");
    const first = await bounds(paragraphs.nth(0));
    assert.ok(first.bottom <= (await bounds(paragraphs.nth(1))).top, "逐段对照后段落重叠");
    await page.getByRole("button", { name: "主题切换" }).click();
    await expect(page.getByRole("button", { name: "主题切换" })).toHaveAccessibleDescription(/当前为深色/);
    await showExamples(page);
    const pre = body.locator("pre");
    const formula = body.getByRole("img", { name: "数学公式" });
    const table = body.getByRole("table");
    const boxes = await Promise.all([pre, formula, table].map(bounds));
    for (const box of boxes) assert.ok(box.left >= column.left - 1 && box.right <= column.right + 1, "技术内容超出正文列");
    assert.ok(boxes[0].bottom <= boxes[1].top && boxes[1].bottom <= boxes[2].top, "代码、公式和表格相互遮挡");
    await checkLocalScroll(pre);
    await checkLocalScroll(table);

    const progress = page.getByRole("progressbar", { name: "正文阅读进度" });
    const track = await bounds(progress);
    for (const name of ["开启专注模式", "退出专注模式"]) {
      await page.getByRole("button", { name }).click();
      if (name === "开启专注模式") await expect(nav).toBeHidden();
      else await expect(nav).toBeVisible();
      const current = await checkColumn(page, body);
      assert.equal(current.left, column.left, `${name}后正文左移或右移`);
      assert.equal(current.right, column.right, `${name}后正文宽度变化`);
      assert.deepEqual(await bounds(progress), track, `${name}后进度条移位`);
    }

    const list = await showRecommendations(page);
    const links = list.getByRole("link");
    await expect(links).toHaveCount(5);
    let previousBottom = (await bounds(body)).bottom;
    for (const link of await links.all()) {
      const box = await bounds(link);
      assert.ok(box.top >= previousBottom && box.left >= column.left - 1 && box.right <= column.right + 1, "推荐链接重叠或越界");
      previousBottom = box.bottom;
    }
  } finally { await context.close(); }
});
