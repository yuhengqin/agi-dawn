import {z} from 'zod';
import {sql,type Db} from '@agidawn/backend/db';
import {Conflict} from '@agidawn/backend/audit';
import {materialFromRow} from '@agidawn/backend/content/capture';
import {materialRepresentationHash} from '@agidawn/backend/modules';
import {READER_FROM,readerVisible,readerBodyAllowed} from '@agidawn/backend/publication/access';
import type {SearchSql} from '@agidawn/backend/publication/search-text';
import type {ArchiveSnapshot,ResearchContext,ResearchField,ResearchHit,ResearchRef,ResearchScope} from '../contracts.ts';
import {listAnnotations} from '../annotations.ts';
import {bodyFragments,splitFragments,type Fragment} from './passages.ts';

export interface DocumentRow {
  document_key:string;fingerprint:string;article_id:string;title:string;source:string;published_at:Date|null;
  discovered_at:Date;captured:Date|null;revision:number|null;raw:string|null;passages:Fragment[]|null;vectors:Buffer|null;
  author:string|null;
  archive:Pick<ArchiveSnapshot,'title'|'sourceName'|'author'|'publishedAt'|'discoveredAt'>|null;
}

export const reference=z.object({
  key:z.string().regex(/^(archive|translation|article|note|mark):[\w-]{1,80}$/),
  fingerprint:z.string().regex(/^[a-f0-9]{32}$/),part:z.int().nonnegative(),
}).strict();

// Read versions from their owners on every request. An index is never evidence that a
// passage still exists. Only immutable archives may cache the text itself.
const documents=sql`
  SELECT 'archive:'||r.id AS document_key,r.article_id,r.representation_hash AS stamp,r.data->>'bodyHtml' AS raw,
    r.body_revision AS revision,r.created_at AS captured,r.data AS snapshot
    FROM reader_snapshots r
  UNION ALL
  SELECT 'note:'||n.article_id,n.article_id,n.version::text,n.text,NULL,n.updated_at,NULL
    FROM reader_notes n WHERE btrim(n.text)<>''
  UNION ALL
  SELECT 'mark:'||m.id,m.article_id,m.version::text,concat_ws(E'\\n',m.quote,nullif(m.note,'')),NULL,NULL,NULL
    FROM reader_annotations m
  UNION ALL
  SELECT 'article:'||a.id,a.id,md5(meta.raw),meta.raw,NULL,a.discovered_at,NULL
    FROM articles a LEFT JOIN publications p ON p.article_id=a.id
    LEFT JOIN reader_metadata_translations mt ON mt.article_id=a.id AND mt.status='translated'
      AND mt.source_title=p.title AND mt.source_summary IS NOT DISTINCT FROM p.summary
    CROSS JOIN LATERAL (SELECT concat_ws(E'\\n',coalesce(p.title,a.title),
      CASE WHEN p.article_id IS NULL THEN a.excerpt ELSE p.summary END,mt.title,mt.summary) AS raw) meta
  UNION ALL
  SELECT 'translation:'||a.id,a.id,md5(row(t.body_revision,t.body_html)::text),t.body_html,t.body_revision,t.updated_at,NULL
    ${READER_FROM}
    JOIN reader_translations t ON t.article_id=a.id AND t.source_html=a.body_html AND t.body_revision=a.body_revision
    WHERE ${readerVisible} AND ${readerBodyAllowed} AND t.status IN ('translated','partial') AND t.body_html IS NOT NULL`;

type SearchRow=DocumentRow & Parameters<typeof materialFromRow>[0] & {stamp:string};
interface Options {scope?:ResearchScope;keys?:string[];pending?:'text'|'model'}
export const researchFingerprint=(stamp:SearchSql)=>sql`md5('research-v1:'||${stamp})`;
export function readDocuments<T extends Options>(db:Db,options:T){
  const {scope,keys,pending}=options;
  type Row=T extends {scope:ResearchScope}?SearchRow:DocumentRow;
  const personal=sql`split_part(d.document_key,':',1) IN ('mark','note')`;
  const stamp=researchFingerprint(sql`d.stamp`);
  return db<Row[]>`SELECT d.document_key,d.article_id,${stamp} AS fingerprint,d.revision,
    coalesce(p.title,a.title) AS title,s.name AS source,a.author,coalesce(p.published_at,a.published_at) AS published_at,
    ${scope?sql`d.stamp,a.id,a.title AS raw_title,a.url AS raw_url,a.published_at AS raw_published_at,
      a.source_id,s.name AS source_name,a.body_revision,a.body_quality,a.body_issues,
      CASE WHEN d.snapshot IS NOT NULL THEN a.body_html END AS quality_html,`:sql``}
    ${keys?sql`d.snapshot-'bodyHtml'`:sql`NULL`} AS archive,
    a.discovered_at,d.captured,i.passages,CASE WHEN i.passages IS NULL THEN d.raw END AS raw,
    ${scope&&!keys?sql`i.vectors`:sql`NULL::bytea`} AS vectors
    FROM (${documents}) d JOIN articles a ON a.id=d.article_id JOIN sources s ON s.id=a.source_id
    LEFT JOIN publications p ON p.article_id=d.article_id
    LEFT JOIN reader_research_index i ON i.document_key=d.document_key AND i.fingerprint=${stamp}
    WHERE a.deleted_at IS NULL ${keys?sql`AND d.document_key=ANY(${keys}::text[])`:sql``}
    ${scope?sql`AND (d.snapshot IS NULL OR d.revision=a.body_revision)`:sql``}
    ${scope==='notes'?sql`AND ${personal}`:scope==='articles'?sql`AND NOT (${personal})`:sql``}
    ${pending?sql`AND (i.document_key IS NULL ${pending==='model'?sql`OR i.vectors IS NULL`:sql``})
      ORDER BY (i.document_key IS NULL) DESC,d.captured DESC NULLS LAST,d.document_key LIMIT 24`:sql``}`;
}
export const fieldOf=(row:DocumentRow)=>row.document_key.split(':')[0] as ResearchField;

// Only new searches follow the live article. A pin, a citation or a previous reading position
// must still resolve its exact snapshot, even after the source or the layout changes.
export function currentSearchDocument(row:SearchRow){
  if(fieldOf(row)!=='archive')return true;
  const capture=materialFromRow(row);
  return capture!==null&&materialRepresentationHash(capture)===row.stamp;
}

export function fragments(row:DocumentRow){
  if(row.passages)return row.passages;
  const field=fieldOf(row);
  if(row.raw===null)throw new Error('Missing research source material');
  return splitFragments(field==='archive'||field==='translation'?bodyFragments(row.raw):[{text:row.raw,block:null}]);
}

export function evidence(row:DocumentRow,part:number,fragment:Fragment):ResearchHit{
  const field=fieldOf(row),archive=row.archive;
  if(field==='archive'&&!archive)throw new Error('An archive citation requires its saved attribution');
  return {
    key:row.document_key,fingerprint:row.fingerprint,part,field,articleId:row.article_id,
    title:archive?archive.title:row.title,source:archive?archive.sourceName:row.source,
    author:archive?archive.author:field==='mark'||field==='note'?null:row.author,
    publishedAt:archive?archive.publishedAt:row.published_at?.toISOString()??null,
    discoveredAt:archive?archive.discoveredAt:row.discovered_at.toISOString(),
    archivedAt:archive?row.captured!.toISOString():null,revision:row.revision,...fragment,
  };
}

export async function resolveEvidence(db:Db,refs:ResearchRef[]){
  if(!refs.length)return [];
  const documents=await readDocuments(db,{keys:[...new Set(refs.map(ref=>ref.key))]});
  const byKey=new Map(documents.map(row=>[row.document_key,{row,parts:fragments(row)}]));
  return refs.map(ref=>{
    const entry=byKey.get(ref.key),fragment=entry?.parts[ref.part];
    return entry&&entry.row.fingerprint===ref.fingerprint&&fragment?evidence(entry.row,ref.part,fragment):null;
  });
}

export async function readContext(articleId:string,input:unknown):Promise<ResearchContext>{
  const ref=reference.parse(input);
  const stale=()=>new Conflict('这条材料已更新或不可用，请重新检索核对。');
  const marks=ref.key.startsWith('mark:')?await listAnnotations(articleId,true):null;
  const [row]=await readDocuments(sql,{keys:[ref.key]});
  if(!row||row.article_id!==articleId||row.fingerprint!==ref.fingerprint)throw stale();
  const parts=fragments(row),part=parts[ref.part];
  if(!part)throw stale();
  const hit=evidence(row,ref.part,part);
  if(marks){
    const mark=marks.items.find(item=>'mark:'+item.id===ref.key);
    if(!mark||row.raw!==[mark.quote,mark.note].filter(Boolean).join('\n'))throw stale();
    return {hit,mark,currentBodyKey:marks.currentBodyKey??null};
  }
  return {hit,before:parts[ref.part-1]?.text,after:parts[ref.part+1]?.text};
}
