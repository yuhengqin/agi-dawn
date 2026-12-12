import {sql,type Db} from "@agidawn/backend/db";
import {materialRepresentationHash,type MaterialCapture} from "@agidawn/backend/modules";
import type {ArchiveSnapshot, SnapshotSummary} from "../contracts.ts";
import {storedMaterial} from '@agidawn/backend/content/capture';

type SnapshotRow = {
  id:string; data:MaterialCapture; representation_hash:string; status:ArchiveSnapshot["status"];
  format_version:number; created_at:Date; completed_at:Date|null;
};

function snapshotFromRow(r:SnapshotRow):ArchiveSnapshot {
  return {id:r.id,...r.data,representationHash:r.representation_hash,status:r.status,formatVersion:r.format_version,
    createdAt:r.created_at.toISOString(),completedAt:r.completed_at?.toISOString()??null};
}
export async function readSnapshot(id:string,db:Db=sql):Promise<ArchiveSnapshot|null> {
  const [row]=await db<SnapshotRow[]>`SELECT * FROM reader_snapshots WHERE id=${id}`;
  return row ? snapshotFromRow(row) : null;
}

export async function listSnapshots(articleId: string): Promise<SnapshotSummary[]> {
  const rows = await sql<Array<Omit<SnapshotSummary, "createdAt"> & {createdAt: Date}>>`
    SELECT id, body_revision AS "bodyRevision", data->>'title' AS title, status, created_at AS "createdAt"
    FROM reader_snapshots WHERE article_id=${articleId} ORDER BY created_at DESC, id DESC`;
  return rows.map(row => ({...row, createdAt: row.createdAt.toISOString()}));
}
export async function currentSnapshot(articleId:string,db:Db=sql):Promise<ArchiveSnapshot|null>{
  const capture=await storedMaterial(db,articleId);if(!capture)return null;
  const [row]=await db<SnapshotRow[]>`SELECT * FROM reader_snapshots WHERE article_id=${articleId} AND body_revision=${capture.bodyRevision} AND representation_hash=${materialRepresentationHash(capture)}`;
  return row ? snapshotFromRow(row) : null;
}
