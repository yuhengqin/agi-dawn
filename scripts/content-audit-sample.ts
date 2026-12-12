import { parseArgs } from "node:util";
import { addDays, beijingDate, beijingMidnight, isoWeekLabel, isoWeekRange } from "@agidawn/contracts/time";
import { shortHash } from "@agidawn/backend/lib/ids";
import { sql } from "@agidawn/backend/db";
import { READER_FROM, readerBodyAllowed, readerVisible } from "@agidawn/backend/publication/access";
import { readerTranslationJoin } from "@agidawn/backend/publication/items";
import { publicSourceName } from "@agidawn/backend/publication/rules";
import { cleanArticlePresentation, figurePresentationIssues } from "@agidawn/backend/content/presentation";

export class AuditError extends Error {}

export function auditOptions(args: string[], now = new Date()) {
  const { values } = parseArgs({ args, options: {
    week: { type: "string", default: isoWeekLabel(beijingDate(now)) },
    limit: { type: "string", default: "10" },
    translations: { type: "string", default: "4" },
    id: { type: "string" }, reference: { type: "string" }, site: { type: "string" }, live: { type: "boolean" },
  } });
  const range = isoWeekRange(values.week);
  if (!range || !/^(8|9|10|11|12)$/.test(values.limit) || !/^[345]$/.test(values.translations)) {
    throw new AuditError("请指定有效的 ISO 周、8–12 篇正文和其中 3–5 篇译文。");
  }
  if (values.id !== undefined && !/^[a-zA-Z0-9_-]{1,80}$/.test(values.id)) throw new AuditError("文章 ID 无效。");
  if (values.site !== undefined && (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(values.site) || !URL.canParse(values.site))) {
    throw new AuditError("请用 http://127.0.0.1:端口 指定本机 Web。");
  }
  if (values.reference !== undefined && (!values.id || !/\.html?$/i.test(values.reference) || values.live)) {
    throw new AuditError("离线检查需要本轮 --id 和单独的 --reference 原网页 HTML 文件。");
  }
  if ((values.live && !values.site) || (values.site && !values.id)) {
    throw new AuditError("在线对照需要本轮 --id 和本机 --site。");
  }
  return { ...values, limit: Number(values.limit), translations: Number(values.translations),
    from: beijingMidnight(addDays(range.start, -21)), until: beijingMidnight(addDays(range.end, 1)) };
}

export interface Candidate {
  id: string;
  source: string;
  abnormal: boolean;
  complex: boolean;
  translation: "complete" | "partial" | null;
}

type Options = ReturnType<typeof auditOptions>;

// Rotate a stable order within each priority tier. No mutable history or random seed.
export function chooseSamples<T extends Candidate>(pool: T[], options: Options) {
  const week = Math.floor(+options.from / (7 * 86400_000));
  const selected = new Map<string, { article: T; reviewTranslation: boolean }>();
  const sources = new Map<string, number>();
  const priority = (item: T) => item.abnormal || item.translation === "partial" ? 0 : item.complex ? 1 : 2;
  function pick(items: T[], count: number, reviewTranslation: boolean) {
    const sorted = items.map(item => ({ item, key: shortHash(item.id) }))
      .sort((a, b) => a.key.localeCompare(b.key));
    for (const level of [0, 1, 2]) {
      if (count <= 0) break;
      const group = sorted.filter(({ item }) => priority(item) === level);
      if (!group.length) continue;
      const offset = (week * count) % group.length;
      const rotated = group.slice(offset).concat(group.slice(0, offset));
      const usage = (item: T) => sources.get(item.source) ?? 0;
      while (count > 0 && rotated.length) {
        const best = rotated.reduce((best, row, i) => usage(row.item) < usage(rotated[best]!.item) ? i : best, 0);
        const { item } = rotated.splice(best, 1)[0]!;
        sources.set(item.source, usage(item) + 1);
        selected.set(item.id, { article: item, reviewTranslation });
        count--;
      }
    }
  }
  pick(pool.filter(row => row.translation), options.translations, true);
  pick(pool.filter(row => !selected.has(row.id)), options.limit - selected.size, false);
  return [...selected.values()];
}

const available = sql`${readerVisible} AND ${readerBodyAllowed} AND a.source_id=p.source_id
  AND a.body_status='ok' AND a.body_revision IS NOT NULL AND nullif(trim(a.body_html),'') IS NOT NULL`;

interface Row extends Omit<Candidate, "abnormal" | "complex"> {
  revision: number; discovered: Date; title: string; publisher: string;
  partial: boolean; refreshing: boolean; short: boolean; technical: boolean; illustrated: boolean; long: boolean;
}

// Only return verifiable, public article addresses. Never echo feed credentials or URL parameters.
export function publisherUrl(value: string, listing: string | null) {
  if (!listing || !URL.canParse(listing) || !URL.canParse(value)) return null;
  const url = new URL(value), feed = new URL(listing);
  if (url.protocol !== "https:" || url.origin !== feed.origin || url.port || url.username || url.password
    || url.search || url.hash || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)
    || /(?:^|\.)(?:localhost|internal|local|jina\.ai|api\.github\.com)$/.test(url.hostname)) return null;
  return url.href;
}

export async function readSample(options: Options) {
  const database = URL.parse(process.env.DATABASE_URL ?? "");
  if (!database || !["postgres:", "postgresql:"].includes(database.protocol) || database.pathname.length < 2
    || sql.options.host.length !== 1 || sql.options.host[0] !== "127.0.0.1") {
    throw new AuditError("请显式设置指向本机 127.0.0.1 的 DATABASE_URL。");
  }
  return sql.begin("isolation level repeatable read read only", async tx => {
    const rows = await tx<Row[]>`
      SELECT p.article_id AS id, p.source_id AS source, s.name AS publisher, p.title,
        a.body_revision AS revision, p.discovered_at AS discovered, a.processing_state='new' AS refreshing,
        a.body_quality='partial' OR a.body_issues <> '[]'::jsonb OR a.body_html LIKE '%data-reader-figure-status="missing"%' AS partial,
        length(a.body_text) < 300 OR a.body_text IS NULL AS short, coalesce(length(a.body_text) >= 12000,false) AS long,
        a.body_html ~* '<(pre|table|math)\\M|data-reader-math' AS technical,
        a.body_html ~* '<(figure|img|video)\\M' AS illustrated,
        CASE WHEN nullif(translated.body_html,'') IS NOT NULL THEN
          CASE WHEN t.complete THEN 'complete' ELSE 'partial' END END AS translation
      ${READER_FROM} ${readerTranslationJoin()}
      LEFT JOIN reader_translations t ON t.article_id=p.article_id AND translated.body_html IS NOT NULL
      WHERE ${available} AND p.discovered_at >= ${options.from} AND p.discovered_at < ${options.until}
        AND p.discovered_at <= now()
      ORDER BY p.discovered_at DESC, p.article_id`;
    const pool = rows.map(row => ({ ...row, abnormal: row.partial || row.short || row.refreshing,
      complex: row.technical || row.illustrated || row.long }));
    const chosen = chooseSamples(pool, options);
    const samples = chosen.map(({ article: a, reviewTranslation }) => ({
      id: a.id, path: "/items/" + a.id, source: publicSourceName(a.publisher), title: a.title,
      revision: a.revision, discovered: a.discovered, translation: a.translation, reviewTranslation,
      reasons: [a.partial && "正文缺失标记", a.refreshing && "更新中", a.short && "短正文或缺少纯文本",
        a.translation === "partial" && "译文不完整", a.technical && "代码、表格或公式", a.illustrated && "图像或视频",
        a.long && "长文"].filter(Boolean),
    }));
    const index = { week: options.week, from: options.from, untilExclusive: options.until, candidates: pool.length,
      requested: { articles: options.limit, translations: options.translations },
      selected: { articles: samples.length, translations: samples.filter(s => s.reviewTranslation).length }, samples };
    if (!options.id) return { index, detail: null };
    const sample = samples.find(item => item.id === options.id);
    if (!sample) throw new AuditError("该文章不在本轮公开样本中，请重新核对周次、配额与许可。");
    const [row] = await tx`
      SELECT p.url, a.published_at, a.author, a.body_html, a.body_issues, a.updated_at,
        CASE WHEN s.kind IN ('rss','web_list') AND NOT s.config @> '{"fetchPublicContent":true}'::jsonb
          THEN substring(CASE WHEN s.kind='rss' THEN s.config->>'feedUrl' ELSE s.config->>'url' END
            FROM '^https://[a-zA-Z0-9.-]+(?:[/?#]|$)') END AS listing,
        translated.body_html AS translated_html, translated.title AS translated_title
      ${READER_FROM} ${readerTranslationJoin()}
      WHERE ${available} AND p.article_id=${sample.id}`;
    if (!row) throw new AuditError("样本正文已不可用。");
    const clean = (html: string) => cleanArticlePresentation(html, {
      url: row.url, publishedAt: row.published_at?.toISOString(), author: row.author, issues: row.body_issues,
    });
    const original = clean(row.body_html);
    return { index, detail: { ...sample, url: publisherUrl(row.url, row.listing), storedAt: row.updated_at as Date,
      issues: [...new Set([...row.body_issues, ...figurePresentationIssues(original)].map(issue => issue.kind))],
      original, translated: row.translated_html ? clean(row.translated_html) : null,
      translatedTitle: sample.reviewTranslation ? row.translated_title as string | null : null } };
  });
}

export type Detail = NonNullable<Awaited<ReturnType<typeof readSample>>["detail"]>;
