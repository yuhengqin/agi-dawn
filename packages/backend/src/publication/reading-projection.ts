import { sql, type Tx } from "../db.ts";
import { readerBodyAllowed, readerVisible, READER_FROM } from "./access.ts";
import { readingMetrics, readerTranslationJoin, type ReadingInput } from "./items.ts";
import { htmlSearchText } from "./search-text.ts";
import {cleanArticlePresentation} from '../content/presentation.ts';
import {linkIndex} from './article-links.ts';

// Include presentation-only edits, direct corrections and the exact translation selected by the module.
// Bump the format number if the cleaning, reading-time or text extraction rules change.
const inputHash = sql`md5(row(1, p.title, p.summary, p.url, extract(epoch FROM p.published_at),
  a.author, a.body_revision, a.body_issues, md5(a.body_html), md5(a.body_text), md5(translated.body_html))::text)`;

export const readingJoin = sql`LEFT JOIN publication_reading reading ON reading.article_id=p.article_id
  AND ${readerBodyAllowed} AND reading.input_hash=${inputHash}`;

/** The caller holds the article lock. A missing or stale projection always has a live read path. */
export async function refreshReading(tx: Tx, id: string) {
  const [row] = await tx<(ReadingInput & {input_hash: string; original_text: string; translated_text: string | null;row_version:string})[]>`
    SELECT p.title, p.summary, p.url, p.published_at, a.author, a.body_revision, a.body_issues,
      true AS body_allowed, a.body_html AS quality_html, a.body_text AS reading_text, translated.body_html AS translated_html,a.xmin::text AS row_version,
      ${inputHash} AS input_hash, ${htmlSearchText(sql`a.body_html`)} AS original_text,
      CASE WHEN translated.body_html IS NOT NULL THEN ${htmlSearchText(sql`translated.body_html`)} END AS translated_text
    ${READER_FROM} ${readerTranslationJoin()} ${readingJoin}
    WHERE p.article_id=${id} AND ${readerVisible} AND ${readerBodyAllowed}
      AND a.body_html IS NOT NULL AND (reading.article_id IS NULL OR reading.link_index->>'revision' IS DISTINCT FROM reading.input_hash
        OR reading.link_index->>'rowVersion' IS DISTINCT FROM a.xmin::text
        OR jsonb_typeof(reading.link_index->'prose') IS DISTINCT FROM 'array')`;
  if (!row) return false;
  const html=cleanArticlePresentation(row.quality_html!,{url:row.url,publishedAt:row.published_at?.toISOString(),author:row.author,issues:row.body_issues});
  const links={...linkIndex(html,row.url,row.input_hash,row.body_revision),rowVersion:row.row_version};
  await tx`INSERT INTO publication_reading (article_id, input_hash, metrics, original_text, translated_text, link_index)
    VALUES (${id}, ${row.input_hash}, ${tx.json(readingMetrics(row) as never)}, ${row.original_text}, ${row.translated_text}, ${tx.json(links)})
    ON CONFLICT (article_id) DO UPDATE SET input_hash=EXCLUDED.input_hash, metrics=EXCLUDED.metrics,
      original_text=EXCLUDED.original_text, translated_text=EXCLUDED.translated_text, link_index=EXCLUDED.link_index`;
  return true;
}
