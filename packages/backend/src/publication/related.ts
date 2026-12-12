import type {ReaderRelation} from '@agidawn/contracts/site';
import {sql} from '../db.ts';
import {READER_FROM,readerVisible} from './access.ts';
import {readerTranslationJoin,READER_SUMMARY_COLUMNS,toReaderItem,withReaderMetadata,type ReaderRow} from './items.ts';
import {readingJoin} from './reading-projection.ts';
import {displayTags} from './rules.ts';
import type {Topic} from './topics.ts';

export async function relatedArticles(article:ReaderRow,exclude:string[],topics:Topic[]){
  const tags=displayTags(article.tags);
  const topicTags=[...new Set(topics.flatMap(topic=>topic.tags))];
  const rows=await sql<ReaderRow[]>`WITH ranked AS MATERIALIZED (
    SELECT p.article_id,p.tags && ${topicTags}::text[] AS shared_topic,p.tags && ${tags}::text[] AS shared_tag,p.sort_at
    ${READER_FROM}
    WHERE ${readerVisible} AND p.article_id<>${article.id} AND NOT (p.article_id=ANY(${exclude}::text[]))
      AND (p.tags && ${[...topicTags,...tags]}::text[] OR p.source_id=${article.source_id})
    ORDER BY shared_topic DESC,shared_tag DESC,p.sort_at DESC,p.article_id DESC LIMIT 3
  )
  SELECT ${READER_SUMMARY_COLUMNS}
    ${READER_FROM} JOIN ranked ON ranked.article_id=p.article_id ${readerTranslationJoin()} ${readingJoin}
    WHERE ${readerVisible}
    ORDER BY ranked.shared_topic DESC,ranked.shared_tag DESC,ranked.sort_at DESC,p.article_id DESC`;
  function reason(row:ReaderRow):ReaderRelation{
    const topic=topics.find(t=>t.tags.some(tag=>row.tags.includes(tag)));
    if(topic)return {kind:'topic',label:topic.name};
    const tag=tags.find(tag=>row.tags.includes(tag));
    return tag?{kind:'tag',label:tag}:{kind:'source'};
  }
  const summaries=await withReaderMetadata(rows.map(toReaderItem));
  return summaries.map((item,i)=>({...item,relation:reason(rows[i]!)}));
}
