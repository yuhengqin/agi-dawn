import type { Db } from "../db.ts";
import { emit,type MaterialCapture } from "../modules.ts";

/** Reads the material accepted by this transaction, never a later mutable article revision. */
export async function storedMaterial(db:Db,articleId:string):Promise<MaterialCapture|null> {
  return (await storedMaterials(db,[articleId]))[0]??null;
}
export async function storedMaterials(db:Db,articleIds:string[]):Promise<MaterialCapture[]> {
  if(!articleIds.length)return [];
  const rows=await db`SELECT a.*,s.name AS source_name FROM articles a JOIN sources s ON s.id=a.source_id WHERE a.id=ANY(${articleIds}::text[])`;
  return rows.filter(a=>a.body_html&&a.body_revision!==null).map(a=>({articleId:a.id,bodyRevision:a.body_revision,bodyHtml:a.body_html,title:a.title,author:a.author,originalUrl:a.url,
    publishedAt:a.published_at?.toISOString()??null,discoveredAt:a.discovered_at.toISOString(),sourceId:a.source_id,sourceName:a.source_name,
    quality:a.body_quality,issues:a.body_issues}));
}
export async function captureStoredMaterial(db:Db,articleId:string):Promise<void> {
  const capture=await storedMaterial(db,articleId);
  if(capture) await emit("articleMaterialStored",capture,db);
}
