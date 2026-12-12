import type {ReaderItemDetail} from "@agidawn/contracts/site";
import {sql} from "../db.ts";
import {withOutline} from '../content/outline.ts';
import {cleanArticlePresentation} from '../content/presentation.ts';
import {locateArticleFigures} from '../content/figure-links.ts';
import {materialRepresentationHash,serverModules} from "../modules.ts";
import {materialFromRow} from "../content/capture.ts";
import {relatedArticles} from "./related.ts";
import {articleReferences} from "./references.ts";
import {READER_COLUMNS,toReaderItem,withReaderMetadata,type ReaderRow} from "./items.ts";
import {READER_FROM,readerVisible} from "./access.ts";
import {listTopics} from "./topics.ts";
import {articleIntro,isChineseBody} from '../content/reading.ts';
import {parallelText} from './parallel.ts';
export async function loadItemDetail(id:string):Promise<{kind:"found";item:ReaderItemDetail}|{kind:"not_found"}>{
  const [row]=await sql<(ReaderRow&{raw_title:string;raw_url:string;raw_published_at:Date|null;identity_key:string})[]>`
    SELECT ${READER_COLUMNS},a.title AS raw_title,a.url AS raw_url,a.published_at AS raw_published_at,a.identity_key
    ${READER_FROM} WHERE p.article_id=${id} AND ${readerVisible}`;
  if(!row)return {kind:"not_found"};
  const capture=materialFromRow({...row,body_quality:row.body_quality==="partial"?"partial":"ready"});
  const input=capture?{articleId:id,bodyRevision:capture.bodyRevision,representationHash:materialRepresentationHash(capture),html:capture.bodyHtml}:null;
  const translated=input&&await serverModules().find(module=>module.publicationTranslation)?.publicationTranslation?.(input);
  const summary=toReaderItem({...row,translated_html:translated?.html});
  let body:ReaderItemDetail['body']=null;
  let sourceHtml='';
  if(input){
    const rewrite=serverModules().find(module=>module.publicationBody)?.publicationBody;
    const clean=(html:string)=>cleanArticlePresentation(html,{url:row.raw_url,publishedAt:row.raw_published_at?.toISOString(),issues:row.body_issues,author:row.author});
    sourceHtml=clean(input.html);
    const html=translated?clean(translated.html):sourceHtml;
    const rendered=clean(rewrite?await rewrite({...input,html}):html.replace(/<img\b[^>]*>/gi,''));
    const sourceFigures=translated&&rendered.includes('data-reader-figure-status="missing"')?sourceHtml:undefined;
    const outlined=withOutline(locateArticleFigures(rendered,row.raw_url,sourceFigures),{excludeFigures:true});
    body={...outlined,language:translated?'translation':'original',contentLanguage:isChineseBody(outlined.html)?'zh':null,complete:translated?.complete??true,readingMinutes:summary.readingMinutes??null};
    if(translated){
      const parallel=parallelText(sourceHtml,outlined.html);
      if(parallel.length)body.parallel=parallel;
    }
  }
  const matching=(await listTopics()).filter(topic=>topic.tags.some(tag=>row.tags.includes(tag)));
  const topics=matching.map(({slug,name})=>({slug,name}));
  const [metadata]=await withReaderMetadata([summary]);
  const references=await articleReferences(row,row.body_status==='ok'?sourceHtml:'',body?.html??'');
  const related=await relatedArticles(row,[...references.outgoing,...references.incoming].map(entry=>entry.id),matching);
  const original=body?{summary:metadata!.summary,html:cleanArticlePresentation(row.quality_html??'',{url:row.raw_url,publishedAt:row.raw_published_at?.toISOString(),author:row.author})}:undefined;
  return {kind:"found",item:{...metadata!,body,intro:articleIntro(metadata!.metadataTranslation?.summary??metadata!.summary,body?.html??null,original),topics,related,references}};
}
