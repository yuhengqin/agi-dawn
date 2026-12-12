import type {RelatedArticle} from '@agidawn/contracts/site';
import {sql} from '../db.ts';
import {READER_FROM,readerVisible} from './access.ts';
import {readerTranslationJoin,READER_SUMMARY_COLUMNS,toReaderItem,withReaderMetadata,type ReaderRow} from './items.ts';
import {readingJoin} from './reading-projection.ts';
import type {Topic} from './topics.ts';

export async function relatedArticles(article:ReaderRow,ranks:Map<string,number>,topics:Topic[]):Promise<RelatedArticle[]>{
  if(!ranks.size&&!topics.length)return [];
  const tags=[...new Set(topics.flatMap(topic=>topic.tags))];
  const candidates=await sql<{id:string;source_id:string;tags:string[]}[]>`
    SELECT p.article_id AS id,p.source_id,p.tags ${READER_FROM}
    WHERE ${readerVisible} AND p.article_id<>${article.id}
      AND (p.article_id=ANY(${[...ranks.keys()]}::text[]) OR p.tags && ${tags}::text[])
    ORDER BY p.sort_at DESC,p.article_id`;
  const ranked=candidates.flatMap(row=>{
    const matches=topics.filter(topic=>topic.tags.some(tag=>row.tags.includes(tag)));
    // A publisher, company, genre or free-form tag by itself is not a recommendation.
    if(!ranks.has(row.id)&&matches.length<2&&!matches.some(topic=>topic.group==='field'))return [];
    return [{...row,rank:ranks.get(row.id)??(matches.length>1?4:5),matches:matches.length}];
  });
  ranked.sort((a,b)=>a.rank-b.rank||b.matches-a.matches);
  // Vary publishers among equally relevant articles without promoting a weaker tier.
  const counts=new Map<string,number>();
  const ordered=ranked.map(row=>{
    const seen=counts.get(row.source_id)??0;
    counts.set(row.source_id,seen+1);
    return {...row,seen};
  }).sort((a,b)=>a.rank-b.rank||a.seen-b.seen).slice(0,10);
  if(!ordered.length)return [];
  const ids=ordered.map(row=>row.id);
  const rows=await sql<ReaderRow[]>`SELECT ${READER_SUMMARY_COLUMNS} ${READER_FROM}
    ${readerTranslationJoin()} ${readingJoin}
    WHERE ${readerVisible} AND p.article_id=ANY(${ids}::text[])
    ORDER BY array_position(${ids}::text[],p.article_id)`;
  const items=await withReaderMetadata(rows.map(toReaderItem));
  let group=0,previous=-1,size=0;
  return items.map(row=>{
    const rank=ordered.find(candidate=>candidate.id===row.id)!.rank;
    // Preserve major relevance differences. A read marker can move a result by at most two rows.
    if(rank!==previous||size===3){previous=rank;group++;size=0;}
    size++;
    return {id:row.id,title:row.metadataTranslation?.title??row.title,source:row.source.name,
      publishedAt:row.publishedAt,discoveredAt:row.discoveredAt,readingMinutes:row.readingMinutes??null,rankGroup:group};
  });
}
