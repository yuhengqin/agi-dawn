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

async function referrers(key:string,id:string){
  // Select by the reverse index first. Only missing, truncated legacy or invalid projections
  // require parsing another article. Never send its HTML as part of the detail response.
  // xmin is only a shortcut for unchanged negatives. Direct edits and restores can
  // invalidate this shortcut, so always recheck the full input hash for candidates.
  const target=sql.json([sha256(key)]);
  const rows=await sql<(Original&{inspect:boolean})[]>`WITH candidates AS MATERIALIZED (
    SELECT p.article_id ${READER_FROM} LEFT JOIN publication_reading r ON r.article_id=p.article_id
      WHERE ${readerVisible} AND ${readable} AND p.article_id<>${id} AND (
        r.link_index->'targets' @> ${target}::jsonb
        OR r.link_index->>'revision' IS DISTINCT FROM r.input_hash OR r.link_index IS NULL
        OR r.link_index->>'bodyRevision' IS DISTINCT FROM a.body_revision::text
        OR r.link_index->>'rowVersion' IS DISTINCT FROM a.xmin::text)
  )
  SELECT ${metadata},a.body_revision,a.author,a.body_issues,${incomplete} AS inspect,
    CASE WHEN ${incomplete} THEN a.body_html END AS html
    ${READER_FROM} JOIN candidates c ON p.article_id=c.article_id ${readerTranslationJoin()} ${readingJoin}
    WHERE ${readerVisible} AND ${readable}
      AND (${incomplete} OR reading.link_index->'targets' @> ${target}::jsonb)
    ORDER BY p.sort_at DESC,p.article_id`;
  return rows.filter(row=>!row.inspect||parse(row).keys.includes(key));
}

export async function articleReferences(article:Pick<Original,'id'|'url'|'identity_key'|'body_revision'>,
  html:string,rendered:string):Promise<ArticleReferences>{
  const parsed=articleLinks(html,article.url,article.body_revision),key=identity(article);
  const [outgoing,incoming]=await Promise.all([destinations(parsed.keys,article.id),key?referrers(key,article.id):[]]);
  const describeArticle=await describe([...outgoing,...incoming]);
  return {outgoing:outgoing.map(describeArticle),incoming:incoming.map(describeArticle),
    positions:outgoing.length?parsed.positions(rendered,new Set(outgoing.map(row=>identity(row)!))):{}};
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
