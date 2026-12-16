import { sql } from "../db.ts";

export const READER_FROM = sql`FROM publications p JOIN articles a ON a.id=p.article_id JOIN sources s ON s.id=p.source_id LEFT JOIN editorial_overrides o ON o.article_id=a.id`;
export const readerVisible = sql`a.deleted_at IS NULL AND p.eligible AND p.visibility<>'withdrawn' AND coalesce(o.visibility,'public')<>'withdrawn' AND s.participation_mode='editorial'`;

// A stale projection must never lend a different publisher's full-text permission to this article.
export const readerBodyAllowed = sql`a.source_id=p.source_id AND s.site_fulltext AND p.visibility='public' AND coalesce(o.visibility,'public')='public'`;

/** Current source permission and manual visibility also apply to stored public resources. */
export async function canReadArticleBody(articleId: string): Promise<boolean> {
  const [row] = await sql`
    SELECT 1 ${READER_FROM}
    WHERE a.id = ${articleId} AND ${readerVisible} AND ${readerBodyAllowed}
      AND a.body_status = 'ok' AND a.body_html IS NOT NULL`;
  return !!row;
}
