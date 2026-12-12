import type {ArticleReferences,BodyIssue,Discussion,ReferenceArticle,ReferenceEvidence} from '@agidawn/contracts/site';
import {cleanArticlePresentation} from '../content/presentation.ts';
import {sql} from '../db.ts';
import {sha256} from '../lib/ids.ts';
import {identityKeyForUrl} from '../lib/url.ts';
import {serverModules} from '../modules.ts';
import {READER_FROM,readerBodyAllowed,readerVisible} from './access.ts';
import {articleLinks} from './article-links.ts';
import {readerTranslationJoin} from './items.ts';
import {readingJoin} from './reading-projection.ts';
import {publicSourceName} from './rules.ts';

type Entry={
  id:string;title:string;summary:string|null;source_name:string;published_at:Date|null;discovered_at:Date;
  identity_key:string;url:string;
};
type Original=Entry&{html:string|null;body_revision:number|null;author:string|null;body_issues:BodyIssue[]};
const metadata=sql`p.article_id AS id,p.title,p.summary,s.name AS source_name,p.published_at,p.discovered_at,a.identity_key,p.url`;
const readable=sql`(${readerBodyAllowed} AND a.body_status='ok' AND a.body_revision IS NOT NULL AND a.body_html IS NOT NULL)`;
const original=sql`a.body_revision,a.author,a.body_issues,CASE WHEN ${readable} THEN a.body_html END AS html`;

function identity(row:Pick<Entry,'identity_key'|'url'>){
  return identityKeyForUrl(row.url,{keepFragment:row.identity_key.includes('#')});
}
function parse(row:Original){
  const html=row.html?cleanArticlePresentation(row.html,{url:row.url,author:row.author,issues:row.body_issues,
    publishedAt:row.published_at?.toISOString()}):'';
  return articleLinks(html,row.url,row.body_revision);
}
async function describe(rows:Entry[]){
  const translations=rows.length?await serverModules().find(module=>module.publicationMetadata)?.publicationMetadata?.(rows):undefined;
  return (row:Entry):ReferenceArticle=>({
    id:row.id,title:translations?.get(row.id)?.title??row.title,source:publicSourceName(row.source_name),
    publishedAt:row.published_at?.toISOString()??null,discoveredAt:row.discovered_at.toISOString(),
  });
}

async function destinations(keys:string[],id:string){
  if(!keys.length)return [];
  const rows=await sql<Entry[]>`SELECT ${metadata} ${READER_FROM}
    WHERE ${readerVisible} AND p.article_id<>${id}
      AND (a.identity_key=ANY(${keys}::text[]) OR a.identity_key !~ '^(url:|x:)')
    ORDER BY p.sort_at DESC,p.article_id`;
  const targets=new Set(keys);
  return rows.filter(row=>targets.has(identity(row)??''));
}

// The previous extractor stopped as soon as the set reached 512 entries. Shorter lists
// are complete if readingJoin verified the input hash. Never trust a partial list.
const incomplete=sql`(reading.link_index IS NULL OR reading.link_index->>'revision' IS DISTINCT FROM reading.input_hash
  OR jsonb_typeof(reading.link_index->'targets') IS DISTINCT FROM 'array'
  OR (NOT (reading.link_index ? 'bodyRevision') AND jsonb_array_length(reading.link_index->'targets')>=512))`;

type Citing=Original&{targets:string[];prose:string[]};
async function referrers(fingerprints:string[],id:string){
  if(!fingerprints.length)return [];
  // xmin only skips unchanged negatives. Verify all positive candidates against the
  // full input hash, and parse original HTML only for missing or obsolete indexes.
  const inspect=sql`(${incomplete} OR jsonb_typeof(reading.link_index->'prose') IS DISTINCT FROM 'array')`;
  const rows=await sql<Citing[]>`WITH candidates AS MATERIALIZED (
    SELECT p.article_id ${READER_FROM} LEFT JOIN publication_reading r ON r.article_id=p.article_id
      WHERE ${readerVisible} AND ${readable} AND p.article_id<>${id} AND (
        r.link_index->'targets' ?| ${fingerprints}::text[]
        OR r.link_index->>'revision' IS DISTINCT FROM r.input_hash OR r.link_index IS NULL
        OR r.link_index->>'bodyRevision' IS DISTINCT FROM a.body_revision::text
        OR r.link_index->>'rowVersion' IS DISTINCT FROM a.xmin::text)
  )
  SELECT ${metadata},a.body_revision,a.author,a.body_issues,
    reading.link_index->'targets' AS targets,reading.link_index->'prose' AS prose,
    CASE WHEN ${inspect} THEN a.body_html END AS html
    ${READER_FROM} JOIN candidates c ON p.article_id=c.article_id ${readerTranslationJoin()} ${readingJoin}
    WHERE ${readerVisible} AND ${readable}
      AND (${incomplete} OR reading.link_index->'targets' ?| ${fingerprints}::text[])
    ORDER BY p.sort_at DESC,p.article_id`;
  for(const row of rows){
    if(row.html===null)continue;
    const parsed=parse(row);
    row.targets=parsed.keys.map(key=>sha256(key));
    row.prose=[...parsed.proseKeys()].map(key=>sha256(key));
  }
  return rows;
}

export async function articleReferences(article:Pick<Original,'id'|'url'|'identity_key'|'body_revision'>,
  html:string,rendered:string){
  const parsed=articleLinks(html,article.url,article.body_revision),key=identity(article);
  const outgoing=await destinations(parsed.keys,article.id);
  const prose=parsed.proseKeys(),own=key?sha256(key):null;
  const sharedTargets=new Map(outgoing.map(row=>[sha256(identity(row)!),prose.has(identity(row)!)]));
  const citing=await referrers([...sharedTargets.keys(),...(own?[own]:[])],article.id);
  const incoming=citing.filter(row=>own&&row.targets.includes(own));
  const describeArticle=await describe([...outgoing,...incoming]);
  const references:ArticleReferences={outgoing:outgoing.map(describeArticle),incoming:incoming.map(describeArticle),
    positions:outgoing.length?parsed.positions(rendered,new Set(outgoing.map(row=>identity(row)!))):{}};

  // Strongest first. A bookmark alone is weaker than an inline reference in prose.
  // A shared card with no surrounding discussion is too weak on its own.
  const ranks=new Map<string,number>();
  for(const row of outgoing)ranks.set(row.id,prose.has(identity(row)!)?0:2);
  for(const row of citing){
    const direct=own&&row.targets.includes(own);
    const common=row.targets.filter(target=>sharedTargets.has(target));
    const both=common.some(target=>sharedTargets.get(target)&&row.prose.includes(target));
    const discussed=common.some(target=>sharedTargets.get(target)||row.prose.includes(target));
    if(ranks.get(row.id)===0||direct&&row.prose.includes(own!))ranks.set(row.id,0);
    else if(direct&&ranks.has(row.id)||both||common.length>=2&&discussed)ranks.set(row.id,1);
    else if(direct)ranks.set(row.id,2);
    else if(discussed&&!ranks.has(row.id))ranks.set(row.id,3);
  }
  return {references,ranks};
}

/** A preview is a live check of one original occurrence and its public destination.
 * Never accept an arbitrary URL and never fetch the publisher. */
export async function linkPreview(id:string,key:string):Promise<ReferenceArticle|null>{
  const [row]=await sql<Original[]>`SELECT ${metadata},${original} ${READER_FROM}
    WHERE ${readerVisible} AND ${readable} AND p.article_id=${id}`;
  if(!row?.html)return null;
  const keys=parse(row).targetsAt(key);
  if(!keys)return null;
  const matches=await destinations(keys,id);
  for(const target of keys){
    const exact=matches.filter(entry=>identity(entry)===target);
    if(exact.length>1)return null;
    if(exact.length)return (await describe(exact))(exact[0]!);
  }
  return null;
}

/** Both endpoints are resolved in the same visibility snapshot, including on deep-link verification. */
export async function referenceEvidence(sourceId:string,targetId:string):Promise<ReferenceEvidence|null>{
  if(sourceId===targetId)return null;
  const rows=await sql<Original[]>`SELECT ${metadata},a.body_revision,a.author,a.body_issues,
    CASE WHEN p.article_id=${sourceId} AND ${readable} THEN a.body_html END AS html
    ${READER_FROM} WHERE p.article_id IN (${sourceId},${targetId}) AND ${readerVisible}`;
  const source=rows.find(row=>row.id===sourceId),target=rows.find(row=>row.id===targetId);
  if(!source?.html||!target)return null;
  const key=identity(target),parsed=parse(source);
  const contexts=parsed.links.filter(link=>key&&link.keys.includes(key)).map(parsed.context);
  if(!contexts.length)return null;
  const describeArticle=await describe(rows);
  return {source:describeArticle(source),target:describeArticle(target),contexts};
}

// Only exact, distinctive public titles (including a current translated title) qualify.
// No keywords, URL slugs, private aliases or inferred author positions.
function distinctive(title:string){
  return title.length<=240&&((title.match(/\p{Script=Han}/gu)?.length??0)>=10||
    (title.match(/\p{L}[\p{L}\p{N}]+/gu)?.length??0)>=4&&title.length>=22);
}

export async function discussions(id:string):Promise<Discussion[]|null>{
  const [current]=await sql<Original[]>`SELECT ${metadata},${original} ${READER_FROM}
    WHERE ${readerVisible} AND p.article_id=${id}`;
  if(!current)return null;
  const here=parse(current),own=identity(current);
  const targets=await destinations(here.keys,id);
  const describeCurrent=await describe([current]);
  let titles=[...new Set([current.title,describeCurrent(current).title])].filter(distinctive);
  if(titles.length){
    const duplicates=await sql<{title:string}[]>`SELECT unnest(ARRAY[p.title,translated.title]) AS title
      ${READER_FROM} ${readerTranslationJoin()} WHERE ${readerVisible} AND p.article_id<>${id}
        AND (p.title=ANY(${titles}::text[]) OR translated.title=ANY(${titles}::text[]))`;
    titles=titles.filter(title=>!duplicates.some(row=>title===row.title));
  }
  if(!targets.length&&!titles.length)return [];
  const keys=targets.map(row=>identity(row)!);
  const candidates=await sql<Original[]>`SELECT ${metadata},${original} ${READER_FROM}
    ${readerTranslationJoin()} ${readingJoin}
    WHERE ${readerVisible} AND ${readable} AND p.article_id<>${id}
      AND NOT (p.article_id=ANY(${targets.map(row=>row.id)}::text[])) AND (
        ${incomplete}
        OR reading.link_index->'targets' ?| ${keys.map(key=>sha256(key))}::text[]
        OR EXISTS (SELECT 1 FROM unnest(${titles}::text[]) t WHERE strpos(reading.original_text,t)>0))
    ORDER BY p.sort_at DESC,p.article_id`;
  const describeArticle=await describe([...targets,...candidates]);
  const results:Discussion[]=[];
  for(const row of candidates){
    const there=parse(row);
    if(own&&there.keys.includes(own))continue;
    const article=describeArticle(row);
    const shared=targets.find(target=>there.keys.includes(identity(target)!));
    if(shared){
      const key=identity(shared)!;
      results.push({kind:'shared',article,target:describeArticle(shared),
        here:here.context(here.links.find(link=>link.keys.includes(key))!),
        there:there.context(there.links.find(link=>link.keys.includes(key))!)});
    }else{
      const mention=there.mention(titles);
      if(mention)results.push({kind:'mention',article,...mention});
    }
    if(results.length===10)break;
  }
  return results;
}
