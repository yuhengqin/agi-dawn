import {sql,type Db} from "@agidawn/backend/db";
import {materialRepresentationHash,type MaterialCapture} from "@agidawn/backend/modules";
import type {ArchiveSnapshot, SnapshotSummary} from "../contracts.ts";
import {storedMaterial} from '@agidawn/backend/content/capture';
import {z} from 'zod';
import {missing} from '../state.ts';
import {compareSnapshots} from './compare.ts';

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

const snapshotId=z.string().regex(/^[\w-]{1,80}$/);
const pair=z.object({from:snapshotId,to:snapshotId}).strict().refine(value=>value.from!==value.to,'请选择两个不同的版本');

export async function readComparison(articleId:string,query:unknown) {
  const {from,to}=pair.parse(query);
  const rows=await sql<(SnapshotRow&{missing_images:number;assets:string|null})[]>`
    SELECT s.*,resources.missing_images,resources.assets FROM reader_snapshots s
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE status<>'ready')::int AS missing_images,
        md5(string_agg(asset_key||':'||coalesce(asset_hash,status),',' ORDER BY asset_key)) AS assets
      FROM reader_snapshot_assets WHERE snapshot_id=s.id
    ) resources
    WHERE s.article_id=${articleId} AND s.id IN (${from},${to}) ORDER BY s.created_at,s.id`;
  const [older,newer]=rows;
  if(!older||!newer)throw missing();
  if(older.id!==from)throw Object.assign(new Error('请先选择较早的版本'),{statusCode:400});
  return compareSnapshots(snapshotFromRow(older),snapshotFromRow(newer),older.missing_images,newer.missing_images,older.assets!==newer.assets);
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
