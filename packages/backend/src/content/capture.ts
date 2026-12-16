import type { Db } from "../db.ts";
import { emit, type MaterialCapture } from "../modules.ts";

type MaterialRow = {
  id: string; raw_title: string; author: string | null; raw_url: string;
  raw_published_at: Date | null; discovered_at: Date; source_id: string; source_name: string;
  body_revision: number | null; quality_html?: string | null;
  body_quality: MaterialCapture["quality"]; body_issues: MaterialCapture["issues"];
};

/** Build the representation from the caller's selected source, quality and permission-filtered HTML. */
export function materialFromRow(row: MaterialRow): MaterialCapture | null {
  if (!row.quality_html || row.body_revision === null) return null;
  return {
    articleId: row.id, bodyRevision: row.body_revision, bodyHtml: row.quality_html, title: row.raw_title,
    author: row.author, originalUrl: row.raw_url, publishedAt: row.raw_published_at?.toISOString() ?? null,
    discoveredAt: row.discovered_at.toISOString(), sourceId: row.source_id, sourceName: row.source_name,
    quality: row.body_quality, issues: row.body_issues,
  };
}

/** Reads the material accepted by this transaction, never a later mutable article revision. */
export async function storedMaterial(db: Db, articleId: string): Promise<MaterialCapture | null> {
  return (await storedMaterials(db, [articleId]))[0] ?? null;
}

export async function storedMaterials(db: Db, articleIds: string[]): Promise<MaterialCapture[]> {
  if (!articleIds.length) return [];
  const rows = await db<MaterialRow[]>`
    SELECT a.id, a.title AS raw_title, a.author, a.url AS raw_url, a.published_at AS raw_published_at,
      a.discovered_at, a.source_id, s.name AS source_name, a.body_revision, a.body_html AS quality_html,
      a.body_quality, a.body_issues
    FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ANY(${articleIds}::text[]) AND a.deleted_at IS NULL`;
  return rows.map(materialFromRow).filter(capture => capture !== null);
}

export async function captureStoredMaterial(db: Db, articleId: string): Promise<void> {
  const capture = await storedMaterial(db, articleId);
  if (capture) await emit("articleMaterialStored", capture, db);
}
