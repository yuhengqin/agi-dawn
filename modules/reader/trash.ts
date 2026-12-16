import {z} from "zod";
import {sql,type Db,type Tx} from "@agidawn/backend/db";
import {audit,Conflict} from "@agidawn/backend/audit";
import {sha256,stableJson} from "@agidawn/backend/lib/ids";
import {exclusionKeys} from "@agidawn/backend/content/materials";
import {captureStoredMaterial} from "@agidawn/backend/content/capture";
import {READER_FROM,readerVisible} from "@agidawn/backend/publication/access";
import {publishArticleTx} from "@agidawn/backend/publication/publish";
import {discardArticleResponses} from "@agidawn/backend/providers/receipts";
import {emit} from "@agidawn/backend/modules";
import {enqueueOn} from "@agidawn/backend/jobs/queue";
import {archiveQueue} from "./archive/capture.ts";
import {removeUnusedAssets} from "./archive/assets.ts";
import type {ArticleTrash,DeletionPreview} from "./contracts.ts";
import {missing} from "./state.ts";

const retention=sql`interval '168 hours'`;
const articleTitle=sql`coalesce(nullif(m.title,''),p.title,a.title)`;
const articleSource=sql`FROM articles a JOIN sources s ON s.id=a.source_id
  LEFT JOIN publications p ON p.article_id=a.id
  LEFT JOIN reader_metadata_translations m ON m.article_id=a.id AND m.status='translated'
    AND m.source_title=p.title AND m.source_summary IS NOT DISTINCT FROM p.summary`;

// Research links refer to documents, including historical snapshots and individual highlights.
async function documentKeys(db:Db,id:string) {
  const rows=await db<{key:string}[]>`SELECT 'archive:'||id AS key FROM reader_snapshots WHERE article_id=${id}
    UNION ALL SELECT 'mark:'||id FROM reader_annotations WHERE article_id=${id}`;
  return ["article:"+id,"translation:"+id,"note:"+id,...rows.map(row=>row.key)];
}

async function preview(db:Db,id:string):Promise<DeletionPreview> {
  const [article]=await db`SELECT ${articleTitle} AS title,s.name AS source,a.xmin::text AS revision,p.revision AS publication,
    o.version AS editorial,r.version AS state,r.starred,n.version AS note,btrim(n.text)<>'' AS has_note
    ${articleSource}
    LEFT JOIN editorial_overrides o ON o.article_id=a.id LEFT JOIN reader_state r ON r.article_id=a.id
    LEFT JOIN reader_notes n ON n.article_id=a.id WHERE a.id=${id} AND a.deleted_at IS NULL`;
  if(!article)throw missing();
  const marks=await db`SELECT id,version,btrim(note)<>'' AS has_note FROM reader_annotations WHERE article_id=${id} ORDER BY id`;
  const keys=await documentKeys(db,id);
  const pins=await db`SELECT q.id,pin FROM reader_questions q CROSS JOIN LATERAL jsonb_array_elements(q.pins) pin
    WHERE pin->>'key'=ANY(${keys}::text[]) ORDER BY q.id,pin`;
  return {title:article.title,source:article.source,hasNote:!!article.has_note,annotations:marks.length,
    selectionNotes:marks.filter(mark=>mark.has_note).length,starred:!!article.starred,pins:pins.length,
    version:sha256(stableJson({id,article,marks,pins}))};
}

export function deletionPreview(id:string) {
  return sql.begin("isolation level repeatable read read only",tx=>preview(tx,id));
}

export async function listTrash():Promise<ArticleTrash> {
  const rows=await sql`SELECT a.id,${articleTitle} AS title,s.name AS source,a.deleted_at,a.deleted_at+${retention} AS expires_at
    ${articleSource} WHERE a.deleted_at>statement_timestamp()-${retention} ORDER BY a.deleted_at DESC,a.id`;
  return {items:rows.map(row=>({id:row.id,title:row.title,source:row.source,
    deletedAt:row.deleted_at.toISOString(),expiresAt:row.expires_at.toISOString()}))};
}

export async function moveToTrash(id:string,input:unknown,actor:string) {
  const {version}=z.object({version:z.string().regex(/^[0-9a-f]{64}$/)}).strict().parse(input);
  return sql.begin(async tx=>{
    // Note, highlight, state and pin writers also lock the article. Re-read after any wait.
    if(!(await tx`SELECT 1 FROM articles WHERE id=${id} AND deleted_at IS NULL FOR UPDATE`).length)throw missing();
    const current=await preview(tx,id);
    if(current.version!==version)throw new Conflict("文章或私人记录已变化，请重新核对后再删除。");
    const [row]=await tx`UPDATE articles SET deleted_at=date_trunc('milliseconds',clock_timestamp())
      WHERE id=${id} RETURNING deleted_at,deleted_at+${retention} AS expires_at`;
    await publishArticleTx(tx,id);
    await emit("articleChanged",{id,kind:"content",reduced:true,reason:"article trashed"},tx);
    const result={deletedAt:row!.deleted_at.toISOString(),expiresAt:row!.expires_at.toISOString()};
    await audit(actor,"content.trash","content:"+id,"移入回收站",null,result,{db:tx});
    return result;
  });
}

export async function restoreArticle(id:string,input:unknown,actor:string) {
  const {deletedAt}=z.object({deletedAt:z.iso.datetime()}).strict().parse(input);
  return sql.begin(async tx=>{
    const [row]=await tx`SELECT deleted_at FROM articles WHERE id=${id} FOR UPDATE`;
    if(!row)throw missing();
    if(row.deleted_at?.toISOString()!==deletedAt)throw new Conflict("文章状态已变化，请刷新回收站。");
    // Use the database clock after obtaining the lock, even if the worker has fallen behind.
    const restored=await tx`UPDATE articles SET deleted_at=NULL,processing_queued_at=NULL
      WHERE id=${id} AND deleted_at>clock_timestamp()-${retention} RETURNING id`;
    if(!restored.length)throw new Conflict("已超过 7 天，文章无法恢复。");
    await publishArticleTx(tx,id);
    await captureStoredMaterial(tx,id);
    const pending=await tx`SELECT id FROM reader_snapshots WHERE article_id=${id} AND status='pending'`;
    for(const snapshot of pending)await enqueueOn(archiveQueue,{snapshotId:snapshot.id},{singletonKey:snapshot.id},tx);
    await emit("articleChanged",{id,kind:"content",reason:"article restored"},tx);
    await audit(actor,"content.restore","content:"+id,"从回收站恢复",{deletedAt},null,{db:tx});
    const [visible]=await tx`SELECT 1 ${READER_FROM} WHERE a.id=${id} AND ${readerVisible}`;
    return {id,visible:!!visible};
  });
}

async function purgeOne(tx:Tx) {
  const [row]=await tx`SELECT a.id,a.source_id,a.identity_key,a.deleted_at,
      CASE WHEN s.kind='json_list' AND s.config->>'externalIdPath'<>'' THEN a.raw->>'externalId' END AS external_id
    FROM articles a JOIN sources s ON s.id=a.source_id WHERE a.deleted_at<=statement_timestamp()-${retention}
    ORDER BY a.deleted_at,a.id LIMIT 1 FOR UPDATE OF a SKIP LOCKED`;
  if(!row)return false;
  const id:string=row.id;
  const hashes=exclusionKeys(row.source_id,row.identity_key,{externalId:row.external_id});
  await tx`INSERT INTO article_exclusions(fingerprint) SELECT unnest(${hashes}::text[]) ON CONFLICT DO NOTHING`;

  const keys=await documentKeys(tx,id);
  await tx`UPDATE reader_questions q SET version=version+1,updated_at=now(),
    pins=coalesce((SELECT jsonb_agg(pin ORDER BY n) FROM jsonb_array_elements(q.pins) WITH ORDINALITY AS p(pin,n)
      WHERE NOT (pin->>'key'=ANY(${keys}::text[]))),'[]'::jsonb)
    WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(q.pins) pin WHERE pin->>'key'=ANY(${keys}::text[]))`;
  await tx`DELETE FROM reader_research_index WHERE document_key=ANY(${keys}::text[])`;
  await tx`DELETE FROM reader_question_inbox i USING reader_snapshots r WHERE r.id=i.snapshot_id AND r.article_id=${id}`;
  await tx`DELETE FROM reader_positions WHERE article_id=${id}`;
  await tx`DELETE FROM reader_state WHERE article_id=${id}`;
  await tx`DELETE FROM reader_notes WHERE article_id=${id}`;
  await tx`DELETE FROM reader_annotations WHERE article_id=${id}`;

  // Snapshot writers take this lock before associating a downloaded file. Only flag files
  // from these snapshots. A separate transaction can retry unlink without losing the reference.
  await tx`SELECT id FROM reader_snapshots WHERE article_id=${id} ORDER BY id FOR UPDATE`;
  await tx`WITH removed AS (
      DELETE FROM reader_snapshot_assets sa USING reader_snapshots r
      WHERE sa.snapshot_id=r.id AND r.article_id=${id} RETURNING sa.asset_hash
    ) UPDATE reader_assets SET pending_removal=true WHERE hash IN (SELECT asset_hash FROM removed)`;
  await tx`DELETE FROM reader_snapshots WHERE article_id=${id}`;
  await discardArticleResponses(tx,id,row.identity_key);
  // Both translation tables, revisions, publications and engagement have cascading foreign keys.
  await tx`DELETE FROM articles WHERE id=${id}`;
  await audit("worker","content.purge","content:"+id,"回收站保留期已满",{deletedAt:row.deleted_at.toISOString()},null,{db:tx});
  return true;
}

export async function purgeTrash() {
  let purged=0;
  while(purged<50&&await sql.begin(purgeOne))purged++;
  return {purged,removedAssets:await removeUnusedAssets()};
}
