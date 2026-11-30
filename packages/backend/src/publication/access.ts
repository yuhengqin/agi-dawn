import { sql } from "../db.ts";

export const READER_FROM = sql`FROM publications p JOIN articles a ON a.id=p.article_id JOIN sources s ON s.id=p.source_id LEFT JOIN editorial_overrides o ON o.article_id=a.id`;
export const readerVisible = sql`p.eligible AND p.visibility<>'withdrawn' AND coalesce(o.visibility,'public')<>'withdrawn' AND s.participation_mode='editorial'`;

// Shared by public queries joining source s, projection p and current manual decision o.
export const readerBodyAllowed = sql`s.site_fulltext AND p.visibility='public' AND coalesce(o.visibility,'public')='public'`;

/** Current source permission and manual visibility also apply to stored public resources. */
export async function canReadArticleBody(articleId: string): Promise<boolean> {
  const [row] = await sql`
    SELECT 1 FROM articles a JOIN sources s ON s.id = a.source_id
    JOIN publications p ON p.article_id = a.id
    LEFT JOIN editorial_overrides o ON o.article_id = a.id
    WHERE a.id = ${articleId} AND s.participation_mode = 'editorial' AND ${readerBodyAllowed}
      AND a.body_status = 'ok' AND a.body_html IS NOT NULL`;
  return !!row;
}
