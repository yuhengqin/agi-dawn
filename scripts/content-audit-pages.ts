import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { chromium, type Browser } from "@playwright/test";
import { fetch } from "undici";
import { config } from "@agidawn/backend/config";
import { guardedFetch } from "@agidawn/backend/lib/http-fetch";
import { assertPageContent } from "@agidawn/backend/lib/page-content";
import { isSignInUrl } from "@agidawn/backend/content/extract";
import { AuditError, publisherUrl, type Detail } from "./content-audit-sample.ts";
import { blocks, compareReference } from "./content-audit-blocks.ts";

const maxBytes = 8 * 1024 * 1024;

async function offlineReference(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new AuditError("需要不超过 8 MiB 的普通原网页 HTML 文件。");
    return await file.readFile("utf8");
  } finally { await file.close(); }
}

async function localPage(base: string, path: string) {
  const response = await fetch(base + path, { redirect: "error", signal: AbortSignal.timeout(15000) });
  if (response.status !== 200 || !response.headers.get("content-type")?.includes("text/html") || !response.body) {
    await response.body?.cancel();
    throw new AuditError(`站内文章页不可用，HTTP ${response.status}，请核对端口、文章和许可。`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > maxBytes) throw new AuditError("站内页面超过 8 MiB。");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Fetch only the selected publication, never a user-supplied target or browser subresources.
async function publisherPage(url: string) {
  if (config.allowPrivateNetworkFetch) throw new AuditError("网络配置不适用于公开对照。");
  const result = await guardedFetch(url, {
    maxBytes, timeoutMs: 20000, redirectPolicy: "same-origin",
    assertTarget(target) {
      const address = new URL(target);
      if (!publisherUrl(target, url) || isSignInUrl(address.origin + decodeURIComponent(address.pathname))) {
        throw new AuditError("原站地址或跳转不符合公开抽检条件，已停止访问。");
      }
    },
  });
  if (result.status !== 200) throw new AuditError(`原站 HTTP ${result.status}，不重试或绕过访问限制。`);
  if (isSignInUrl(result.url) || !result.headers.get("content-type")?.includes("text/html")) {
    throw new AuditError("原站返回登录页或非 HTML 内容。");
  }
  return result.text();
}

async function inspect(browser: Browser, html: string, site: boolean, url: string | null) {
  const page = await browser.newPage({ javaScriptEnabled: false, offline: true, serviceWorkers: "block",
    acceptDownloads: false, viewport: { width: 1440, height: 1000 } });
  try {
    // Isolate the two documents. No direct navigation to either real origin, including meta refresh.
    await page.route("**/*", route => route.request().url() === "https://audit.invalid/" && route.request().isNavigationRequest()
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html,
        headers: { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; sandbox" } })
      : route.abort());
    await page.goto("https://audit.invalid/", { timeout: 10000 });
    const result = await page.evaluate(local => {
      const roots = local ? [".article-prose"] : [
        '[itemprop="articleBody"]', "article.gh-article .gh-content", ".blog-detail-container .blocks-container",
        "article", "main",
      ];
      const title = document.title, heading = document.querySelector("h1")?.textContent ?? "";
      const modified = document.querySelector('meta[property="article:modified_time"],meta[itemprop="dateModified"]')?.getAttribute("content")
        ?? document.querySelector('time[itemprop="dateModified"]')?.getAttribute("datetime");
      const original = document.querySelector(".article-original-link")?.getAttribute("href");
      for (const node of document.querySelectorAll("script,noscript,template,nav,footer,aside,form,button,[hidden],[aria-hidden=true]")) node.remove();
      if (!local) for (const node of document.querySelectorAll("article > header:has(h1),article > h1")) node.remove();
      for (const selector of roots) {
        const matches = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(el => el.checkVisibility());
        if (!matches.length) continue;
        if (matches.length !== 1) return null;
        const root = matches[0]!;
        const hidden = Array.from(root.querySelectorAll("*")).filter(el => {
          const style = getComputedStyle(el);
          return style.display === "none" || style.visibility === "hidden";
        });
        for (const el of hidden) el.remove();
        return { title, heading, selector, modified, original, html: root.innerHTML, lead: root.innerText.slice(0, 1000) };
      }
      return null;
    }, site);
    if (!result) throw new AuditError(site ? "站内未找到唯一正文区域，核对版本、页面状态和许可。" : "原网页没有唯一、可见的正文区域。");
    if (site && result.original !== url) throw new AuditError("站内原文链接不匹配，请核对 Web 与数据库归属。");
    assertPageContent(result.title, result.lead);
    assertPageContent(result.heading, "");
    const modified = result.modified && /T.+(?:Z|[+-]\d\d:\d\d)$/.test(result.modified) ? new Date(result.modified) : null;
    return { selector: result.selector, blocks: blocks(result.html, url),
      modified: modified && +modified <= Date.now() ? modified : null };
  } finally { await page.close(); }
}

type PageInput = Pick<Detail, "url" | "path" | "original" | "translated" | "storedAt">;

export async function comparePages(detail: PageInput, input: { reference?: string; site?: string; live?: boolean }) {
  let stage = "browser";
  let browser: Browser | undefined;
  let site;
  try {
    browser = await chromium.launch({ headless: true });
    if (input.site) {
      stage = "local-web";
      if (!detail.url) throw new AuditError("原站链接无法安全核对，请单独使用已确认的离线原网页。");
      const rendered = await inspect(browser, await localPage(input.site, detail.path), true, detail.url);
      const displayed = blocks(detail.translated ?? detail.original, detail.url);
      const images = (items: typeof displayed) => items.filter(b => b.kind === "image").length;
      const text = (items: typeof displayed) => items.filter(b => b.kind !== "image").map(b => b.text).join("");
      site = { expectedImages: images(displayed), displayedImages: images(rendered.blocks),
        sameText: text(displayed) === text(rendered.blocks),
        notices: rendered.blocks.filter(b => /图片未能保存|图片正在保存/.test(b.text)).map(b => b.n) };
    }
    if (!input.reference && !input.live) return { status: "unknown", reason: "no-reference", site };
    stage = input.reference ? "offline-html" : "publisher";
    if (input.live && (!input.site || !detail.url)) throw new AuditError("在线对照缺少已核实的地址。");
    const html = input.reference ? await offlineReference(input.reference) : await publisherPage(detail.url!);
    stage = "publisher-dom";
    const reference = await inspect(browser, html, false, detail.url);
    return { ...compareReference(reference.blocks, blocks(detail.original, detail.url), detail.storedAt, reference.modified),
      site, root: reference.selector, reference: reference.blocks };
  } catch (error) {
    const reason = error instanceof AuditError ? error.message : {
      browser: "请检查 Playwright Chromium 和系统运行库。",
      "local-web": "请核对 Web 端口、服务归属、响应大小和超时。",
      "offline-html": "请核对原网页路径、读取权限和文件类型。",
      publisher: "请检查公开地址、DNS、同源重定向、传输环境、响应大小和超时。",
      "publisher-dom": "原网页可能为错误页、访问验证或动态内容，无法取得可靠参照。",
    }[stage];
    return { status: "unknown", stage, reason, site };
  } finally { await browser?.close(); }
}
