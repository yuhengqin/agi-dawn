import {sql,type Db,type Tx} from "@agidawn/backend/db";
import {materialRepresentationHash,type MaterialCapture} from "@agidawn/backend/modules";
import type {ArchiveSnapshot, SnapshotSummary} from "../contracts.ts";
import {storedMaterial,storedMaterials} from '@agidawn/backend/content/capture';

type SnapshotRow = {
  id:string; data:MaterialCapture; representation_hash:string; status:ArchiveSnapshot["status"];
  format_version:number; created_at:Date; completed_at:Date|null;
};

function snapshotFromRow(r:SnapshotRow):ArchiveSnapshot {
  return {id:r.id,...r.data,representationHash:r.representation_hash,status:r.status,formatVersion:r.format_version,
    createdAt:r.created_at.toISOString(),completedAt:r.completed_at?.toISOString()??null};
}
export async function readSnapshot(id:string,db:Db=sql):Promise<ArchiveSnapshot|null> {
  const [row]=await db<SnapshotRow[]>`SELECT r.* FROM reader_snapshots r JOIN articles a ON a.id=r.article_id WHERE r.id=${id} AND a.deleted_at IS NULL`;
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

/** Use the same identity as currentSnapshot. A newer capture can have the same body revision. */
export async function currentArchiveSummary(tx:Tx){
  const counts={complete:0,partial:0,pending:0,unmatched:0,failedImages:0,pendingImages:0};
  const missing:string[]=[];
  const articles=await tx<{id:string}[]>`SELECT id FROM articles
    WHERE deleted_at IS NULL AND body_html IS NOT NULL AND body_revision IS NOT NULL ORDER BY id`;
  for(let start=0;start<articles.length;start+=128){
    const ids=articles.slice(start,start+128).map(a=>a.id);
    const materials=await storedMaterials(tx,ids);
    const keys=materials.map(m=>({article:m.articleId,revision:m.bodyRevision,hash:materialRepresentationHash(m)}));
    const rows=await tx<{article_id:string;status:ArchiveSnapshot['status'];failed:number;pending:number}[]>`
      SELECT r.article_id,r.status,count(*) FILTER (WHERE a.status='failed')::int AS failed,
        count(*) FILTER (WHERE a.status='pending')::int AS pending
      FROM jsonb_to_recordset(${tx.json(keys)}) AS k(article text,revision int,hash text)
      JOIN reader_snapshots r ON r.article_id=k.article AND r.body_revision=k.revision AND r.representation_hash=k.hash
      LEFT JOIN reader_snapshot_assets a ON a.snapshot_id=r.id
      GROUP BY r.id`;
    counts.unmatched+=ids.length-rows.length;
    if(ids.length>rows.length&&missing.length<10){
      const matched=new Set(rows.map(row=>row.article_id));
      missing.push(...ids.filter(id=>!matched.has(id)).slice(0,10-missing.length));
    }
    for(const row of rows){
      counts[row.status]++;
      counts.failedImages+=row.failed;
      counts.pendingImages+=row.pending;
    }
  }
  return {counts,missing};
}
