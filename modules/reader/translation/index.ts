import {sql,type Db} from '@agidawn/backend/db';
import {emit,type MaterialCapture,type PublishedBodyInput} from '@agidawn/backend/modules';
import {shutdownSignal} from '@agidawn/backend/lib/shutdown';
import {refreshReading} from "@agidawn/backend/publication/reading-projection";
import {canReadArticleBody} from '@agidawn/backend/publication/access';
import {completeReceipt,rejectReceivedResponse,ModelOutputError,failureKind} from '@agidawn/backend/providers/receipts';
import {requestTranslation,StaleTranslation} from './model.ts';
import {isChineseBody,translateHtml} from './body.ts';

/** Only this creation event grants eligibility; republishing old articles cannot opt them in. */
export async function registerTranslation({id}:{id:string},tx:Db){
  await tx`INSERT INTO reader_translations(article_id) VALUES(${id}) ON CONFLICT DO NOTHING`;
}
export async function captureTranslation(capture:MaterialCapture,tx:Db){
  await tx`UPDATE reader_translations SET body_revision=${capture.bodyRevision},source_html=${capture.bodyHtml},body_html=NULL,
    status='pending',complete=false,attempts=0,error=NULL,updated_at=now()
    WHERE article_id=${capture.articleId} AND (body_revision IS DISTINCT FROM ${capture.bodyRevision} OR source_html IS DISTINCT FROM ${capture.bodyHtml})`;
}
export async function publicationTranslation(input:PublishedBodyInput){
  const [row]=await sql`SELECT body_html,complete FROM reader_translations WHERE article_id=${input.articleId}
    AND body_revision=${input.bodyRevision} AND source_html=${input.html} AND status IN ('translated','partial')`;
  return row?.body_html?{html:String(row.body_html),complete:Boolean(row.complete)}:null;
}

export async function translatePending(started=Date.now(),durationMs=240_000){
  if(process.env.MODEL_CALLS_ENABLED!=='true')return {done:0};
  let done=0;
  const rows=await sql`SELECT t.article_id,t.body_revision,t.source_html,a.language FROM reader_translations t
    JOIN articles a ON a.id=t.article_id WHERE t.status='pending' AND t.source_html IS NOT NULL
    AND a.body_revision=t.body_revision AND a.body_html=t.source_html ORDER BY t.updated_at,t.article_id`;
  for(const row of rows){
    if(done>=30||Date.now()-started>durationMs||shutdownSignal.signal.aborted)break;
    const articleId=String(row.article_id),revision=Number(row.body_revision),source=String(row.source_html);
    if(!await canReadArticleBody(articleId))continue;
    if(isChineseBody(source,row.language)){
      await sql`UPDATE reader_translations SET status='skipped',error='already Chinese',updated_at=now()
        WHERE article_id=${articleId} AND body_revision=${revision} AND source_html=${source}`;
      continue;
    }
    try{
      let model:string|null=null;
      const review=!!process.env.LLM_REVIEW_MODEL?.trim();
      if(!review&&(await sql`SELECT 1 FROM receipts WHERE service='llm' AND purpose='review_body'
        AND subject=${'article:'+articleId+'@'+revision} AND status IN ('pending','received','unknown') LIMIT 1`).length)continue;
      const result=await translateHtml(source,async(parts,retry,context)=>{
        const answer=await requestTranslation(articleId,revision,parts,retry,'translate_body',context);
        model=answer.model;
        return answer;
      },undefined,review?async(parts,drafts,context)=>{
        return requestTranslation(articleId,revision,parts,undefined,'review_body',context,drafts);
      }:undefined);
      if(!result.segments&&result.receiptIds.length){
        // A bad review does not invalidate the paid first draft.
        const invalid=result.reviewIds.length?result.reviewIds:result.receiptIds;
        for(const id of new Set(invalid))await rejectReceivedResponse(id,'translation lost protected content');
        throw new ModelOutputError('No usable translated segments');
      }
      await sql.begin(async tx=>{
        // Match the article -> translation lock order used by material capture.
        await tx`SELECT id FROM articles WHERE id=${articleId} FOR UPDATE`;
        const saved=await tx`UPDATE reader_translations SET body_html=${result.segments?result.html:null},complete=${result.complete},
          status=${result.segments?(result.complete?'translated':'partial'):'skipped'},model=${model},error=NULL,updated_at=now()
          WHERE article_id=${articleId} AND body_revision=${revision} AND source_html=${source} AND status='pending' RETURNING article_id`;
        for(const id of new Set(result.receiptIds))await completeReceipt(tx,id);
        if(saved.length)await refreshReading(tx,articleId);
        if(saved.length)await emit('articleChanged',{id:articleId,kind:'body',reason:'body translation'},tx);
      });
      done++;
    }catch(error){
      if(error instanceof StaleTranslation)continue;
      const kind=failureKind(error);
      if(shutdownSignal.signal.aborted||['off','budget','busy','outage'].includes(kind))break;
      if(kind==='unknown')continue;
      await sql`UPDATE reader_translations SET attempts=attempts+1,status=CASE WHEN attempts+1>=3 THEN 'failed' ELSE 'pending' END,
        error=${(error instanceof Error?error.message:String(error)).slice(0,300)},updated_at=now()
        WHERE article_id=${articleId} AND body_revision=${revision} AND source_html=${source} AND status='pending'`;
    }
  }
  return {done};
}
