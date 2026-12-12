import {sql} from "../db.ts";
import type {ReaderBodyState,ReaderItemSummary,BodyIssue} from "@agidawn/contracts/site";
import {publicSourceName,displayTags} from "./rules.ts";
import {readerBodyAllowed} from "./access.ts";
import {serverModules} from '../modules.ts';
import {cleanSummary} from '../content/snippets.ts';
import {cleanArticlePresentation,figurePresentationIssues} from '../content/presentation.ts';
import {estimateReadingMinutes,isTruncatedExcerpt} from '../content/reading.ts';
import {stripTags} from '../lib/text.ts';
type ReadingMetrics = {readingMinutes: number | null; summaryTruncated: boolean; inferred: BodyIssue[]};
export interface ReaderRow {
  metrics?: ReadingMetrics | null;
  id:string;title:string;summary:string|null;source_id:string;source_name:string;author:string|null;
  url:string;published_at:Date|null;discovered_at:Date;sort_at:Date;category:string|null;tags:string[];
  body_status:string;body_revision:number|null;body_allowed:boolean;
  processing_state:string;body_quality:string;body_issues:BodyIssue[];
  views:number;likes:number;
  quality_html?:string|null;reading_text?:string|null;translated_html?:string|null;
}
const baseColumns=sql`p.article_id AS id,p.title,p.summary,p.source_id,s.name AS source_name,a.author,
 p.url,p.published_at,p.discovered_at,p.sort_at,p.category,p.tags,a.body_status,a.body_revision,
 (${readerBodyAllowed}) AS body_allowed,a.processing_state,a.body_quality,a.body_issues,
 (SELECT coalesce(sum(e.views),0) FROM article_engagement e WHERE e.article_id=p.article_id) AS views,
 (SELECT count(*) FROM article_engagement e WHERE e.article_id=p.article_id AND e.liked) AS likes`;
export const READER_SUMMARY_COLUMNS=sql`${baseColumns}, reading.metrics,
 CASE WHEN ${readerBodyAllowed} AND reading.article_id IS NULL THEN a.body_html END AS quality_html,
 CASE WHEN ${readerBodyAllowed} AND reading.article_id IS NULL THEN a.body_text END AS reading_text,
 CASE WHEN ${readerBodyAllowed} AND reading.article_id IS NULL THEN translated.body_html END AS translated_html`;
export const READER_COLUMNS=sql`${baseColumns},
 CASE WHEN ${readerBodyAllowed} THEN a.body_html ELSE NULL END AS quality_html,
 CASE WHEN ${readerBodyAllowed} THEN a.body_text ELSE NULL END AS reading_text`;
export function readerTranslationJoin(){
  const module=serverModules().find(module=>module.publicationSearch);
  const projection=module?.publicationSearch?.({articleId:sql`p.article_id`,title:sql`p.title`,summary:sql`p.summary`,bodyRevision:sql`a.body_revision`,bodyHtml:sql`a.body_html`,bodyAllowed:readerBodyAllowed})
    ??sql`SELECT NULL::text AS title,NULL::text AS summary,NULL::text AS body_html`;
  return sql`LEFT JOIN LATERAL (${projection}) AS translated ON true`;
}
function readerBodyState(row:ReaderRow,permitted:boolean,inferred:BodyIssue[]):ReaderBodyState{
  const issues=permitted?[...row.body_issues,...inferred].filter((issue,index,all)=>all.findIndex(value=>value.kind===issue.kind&&value.message===issue.message)===index):[];
  return {status:!permitted?"not-permitted":row.body_status==="ok"?row.body_quality==="partial"||issues.length?"partial":"ready":row.processing_state==="failed"||row.body_status==="none"?"unavailable":"pending",
    bodyRevision:permitted?row.body_revision:null,refreshPending:permitted&&row.body_revision!==null&&row.processing_state==="new",issues};
}
export type ReadingInput = Pick<ReaderRow, "title"|"summary"|"url"|"published_at"|"body_allowed"|"author"|
  "body_issues"|"body_revision"|"quality_html"|"translated_html"|"reading_text">;
export function readingMetrics(row: ReadingInput): ReadingMetrics {
  const excerpt=cleanSummary(row.summary,{title:row.title,url:row.url});
  const permitted=row.body_allowed;
  const context={url:row.url,publishedAt:row.published_at?.toISOString(),issues:row.body_issues,author:row.author};
  const original=permitted&&row.quality_html?cleanArticlePresentation(row.quality_html,context):null;
  const readable=original!==null&&row.translated_html?cleanArticlePresentation(row.translated_html,context):original;
  const readingMinutes=readable&&row.body_revision!==null?estimateReadingMinutes(stripTags(readable)):null;
  return {readingMinutes, summaryTruncated:isTruncatedExcerpt(excerpt,row.reading_text??null),
    inferred:original?figurePresentationIssues(original):[]};
}
export function toReaderItem(row:ReaderRow):ReaderItemSummary{
  const {readingMinutes,summaryTruncated,inferred}=row.metrics??readingMetrics(row);
  return {id:row.id,title:row.title,summary:row.summary,source:{id:row.source_id,name:publicSourceName(row.source_name)},author:row.author,links:{original:row.url},
    publishedAt:row.published_at?.toISOString()??null,discoveredAt:row.discovered_at.toISOString(),timelineAt:row.sort_at.toISOString(),category:row.category,tags:displayTags(row.tags),bodyState:readerBodyState(row,row.body_allowed,inferred),engagement:{views:row.views,likes:row.likes},readingMinutes,summaryTruncated};
}
export async function withReaderMetadata(items:ReaderItemSummary[],known?:Map<string,import('@agidawn/contracts/site').ReaderMetadataTranslation>){
  if(!items.length)return items;
  const translations=known??await serverModules().find(module=>module.publicationMetadata)?.publicationMetadata?.(items);
  return items.map(item=>{
    const translated=translations?.get(item.id),context={title:item.title,url:item.links.original};
    const summary=cleanSummary(item.summary,{...context,truncated:item.summaryTruncated});
    const translatedContext={...context,title:translated?.title,truncated:item.summaryTruncated};
    const translatedSummary=translated?cleanSummary(translated.summary,translatedContext):null;
    const before=translated?.summary?cleanSummary(translated.summary,{...context,title:translated.title}):cleanSummary(item.summary,context);
    return {...item,summary,summaryTruncated:!!item.summaryTruncated&&(translatedSummary??summary)===before,metadataTranslation:translated?{
      title:translated.title,summary:translatedSummary,
    }:null};
  });
}
