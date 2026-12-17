import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { WebServer } from "../web-server.ts";
import { compact, note, openArticle, showBilingual, showExamples, showRecommendations, startArticleWeb, wide } from "./article.ts";

let web: WebServer;
test.beforeAll(async () => { web = await startArticleWeb(); });
test.afterAll(async () => { await web?.stop(); });

// Geometry tests keep system fonts. The note quotation has its own serif stack outside the site tokens.
async function pinFonts(page: Page) {
  for (const weight of [400, 700]) {
    const path = fileURLToPath(new URL(`../../../../assets/og-fonts/noto-sans-sc-${weight}.ttf`, import.meta.url));
    await page.route(`${web.origin}/visual-${weight}.ttf`, route => route.fulfill({ path, contentType: "font/ttf" }));
  }
  await page.addStyleTag({ content: `
    @font-face { font-family: VisualSans; font-weight: 400; src: url("/visual-400.ttf"); }
    @font-face { font-family: VisualSans; font-weight: 700; src: url("/visual-700.ttf"); }
    :root { --font-sans: VisualSans; --font-mono: KaTeX_Typewriter, VisualSans; }
    :root :is(dialog, .note-window) blockquote { font-family: VisualSans; }
  ` });
  await page.evaluate(async () => {
    for (const font of ["400 16px VisualSans", "700 16px VisualSans", "13px KaTeX_Typewriter", "18px KaTeX_Main"]) {
      if (!(await document.fonts.load(font)).length) throw new Error(`Missing visual test font: ${font}`);
    }
    await document.fonts.ready;
  });
}

test("1440 · 正文、划线笔记与深色专注阅读", async ({ page }) => {
  await page.setViewportSize(wide);
  await openArticle(page, web.origin, "owner");
  await pinFonts(page);
  await expect(page.getByRole("navigation", { name: "本文目录" })).toBeVisible();
  await expect.soft(page).toHaveScreenshot("article-light-1440.png");

  await page.getByRole("button", { name: /查看选区笔记/ }).click();
  const dialog = page.getByRole("dialog", { name: "选区笔记" });
  await expect(dialog.getByLabel("笔记内容")).toHaveValue(note);
  await expect.soft(dialog).toHaveScreenshot("note-light-1440.png");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: "主题切换" }).click();
  await page.getByRole("button", { name: "开启专注模式" }).click();
  await page.mouse.move(0, 0);
  await expect(page.getByRole("navigation", { name: "主导航" })).toBeHidden();
  await showExamples(page);
  await expect.soft(page).toHaveScreenshot("examples-focus-dark-1440.png");
});

test("1024 · 深色逐段对照与浅色文末推荐", async ({ page }) => {
  await page.setViewportSize(compact);
  await openArticle(page, web.origin, "guest");
  await pinFonts(page);
  const theme = page.getByRole("button", { name: "主题切换" });
  await theme.click();
  await page.mouse.move(0, 0);
  await showBilingual(page);
  await expect.soft(page).toHaveScreenshot("bilingual-dark-1024.png");

  await theme.click();
  await page.mouse.move(0, 0);
  await showRecommendations(page);
  await expect.soft(page).toHaveScreenshot("recommendations-light-1024.png");
});
