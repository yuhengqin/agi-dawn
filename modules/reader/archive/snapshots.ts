import {sql,type Db} from "@agidawn/backend/db";
import {materialRepresentationHash} from "@agidawn/backend/modules";
import type {ArchiveSnapshot} from "../contracts.ts";
import {storedMaterial} from '@agidawn/backend/content/capture';

export async function readSnapshot(id:string,db:Db=sql):Promise<ArchiveSnapshot|null> {
  const [r]=await db`SELECT * FROM reader_snapshots WHERE id=${id}`;
  if(!r) return null;
  return {id:r.id,...r.data,representationHash:r.representation_hash,status:r.status,formatVersion:r.format_version,
    createdAt:r.created_at.toISOString(),completedAt:r.completed_at?.toISOString()??null};
}
export async function listSnapshots(articleId:string) {
  const rows=await sql`SELECT id FROM reader_snapshots WHERE article_id=${articleId} ORDER BY created_at DESC,id DESC`;
  return Promise.all(rows.map(r=>readSnapshot(r.id)));
}
export async function currentSnapshot(articleId:string,db:Db=sql):Promise<ArchiveSnapshot|null>{
  const capture=await storedMaterial(db,articleId);if(!capture)return null;
  const [row]=await db`SELECT id FROM reader_snapshots WHERE article_id=${articleId} AND body_revision=${capture.bodyRevision} AND representation_hash=${materialRepresentationHash(capture)}`;
  return row?readSnapshot(row.id,db):null;
}
