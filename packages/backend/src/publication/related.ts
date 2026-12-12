import type {ReaderRelation} from '@agidawn/contracts/site';
import {sql} from '../db.ts';
import {sha256} from '../lib/ids.ts';
import {identityKeyForUrl} from '../lib/url.ts';
import {READER_FROM,readerBodyAllowed,readerVisible} from './access.ts';
import {referenceKeys} from './article-links.ts';
import {readerTranslationJoin,READER_SUMMARY_COLUMNS,toReaderItem,withReaderMetadata,type ReaderRow} from './items.ts';
import {readingJoin} from './reading-projection.ts';
import {displayTags} from './rules.ts';
import type {Topic} from './topics.ts';

type Row=ReaderRow&{outgoing:boolean;incoming:boolean};

export async function relatedArticles(article:ReaderRow&{identity_key:string},html:string,topics:Topic[]){
  const targets=referenceKeys(html,article.url);
  const own=article.identity_key.startsWith('url:')||article.identity_key.startsWith('x:')
    ?article.identity_key:identityKeyForUrl(article.url);
  const tags=displayTags(article.tags);
  const topicTags=[...new Set(topics.flatMap(topic=>topic.tags))];
  // The reverse index is only a candidate list. A withdrawal, a changed input hash, or a
  // revoked full-text grant invalidates the relationship even before a subsequent rebuild.
  const rows=await sql<Row[]>`WITH referring AS MATERIALIZED (
    SELECT p.article_id ${READER_FROM} ${readerTranslationJoin()} ${readingJoin}
    WHERE ${readerVisible} AND ${readerBodyAllowed} AND a.body_status='ok'
      AND reading.link_index->>'revision'=reading.input_hash
      AND reading.link_index->'targets' @> ${sql.json([sha256(own??article.identity_key)])}::jsonb
  ), ranked AS MATERIALIZED (
    SELECT p.article_id,a.identity_key=ANY(${targets}::text[]) AS outgoing,referring.article_id IS NOT NULL AS incoming,
      p.tags && ${topicTags}::text[] AS shared_topic,p.tags && ${tags}::text[] AS shared_tag,p.sort_at
    ${READER_FROM} LEFT JOIN referring ON referring.article_id=p.article_id
    WHERE ${readerVisible} AND p.article_id<>${article.id}
      AND (a.identity_key=ANY(${targets}::text[]) OR referring.article_id IS NOT NULL
        OR p.tags && ${[...topicTags,...tags]}::text[] OR p.source_id=${article.source_id})
    ORDER BY outgoing DESC,incoming DESC,shared_topic DESC,shared_tag DESC,p.sort_at DESC,p.article_id DESC LIMIT 3
  )
  SELECT ${READER_SUMMARY_COLUMNS},ranked.outgoing,ranked.incoming
    ${READER_FROM} JOIN ranked ON ranked.article_id=p.article_id ${readerTranslationJoin()} ${readingJoin}
    WHERE ${readerVisible}
    ORDER BY ranked.outgoing DESC,ranked.incoming DESC,ranked.shared_topic DESC,ranked.shared_tag DESC,ranked.sort_at DESC,p.article_id DESC`;
  function reason(row:Row):ReaderRelation{
    if(row.outgoing)return {kind:row.incoming?'mutual':'references'};
    if(row.incoming)return {kind:'referenced-by'};
    const topic=topics.find(t=>t.tags.some(tag=>row.tags.includes(tag)));
    if(topic)return {kind:'topic',label:topic.name};
    const tag=tags.find(tag=>row.tags.includes(tag));
    return tag?{kind:'tag',label:tag}:{kind:'source'};
  }
  const summaries=await withReaderMetadata(rows.map(toReaderItem));
  return summaries.map((item,i)=>({...item,relation:reason(rows[i]!)}));
}
