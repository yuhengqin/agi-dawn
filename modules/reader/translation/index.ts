import {sql,type Db} from '@agidawn/backend/db';
import {emit,type MaterialCapture,type PublishedBodyInput} from '@agidawn/backend/modules';
import {shutdownSignal} from '@agidawn/backend/lib/shutdown';
import {refreshReading} from "@agidawn/backend/publication/reading-projection";
import {canReadArticleBody} from '@agidawn/backend/publication/access';
import {completeReceipt,rejectReceivedResponse,ModelOutputError,failureKind} from '@agidawn/backend/providers/receipts';
import {assertBodyEligible,requestTranslation,StaleTranslation} from './model.ts';
import {isChineseBody,translateHtml} from './body.ts';
import type {Finding} from './facts.ts';

/** Only this creation event grants eligibility; republishing old articles cannot opt them in. */
export async function registerTranslation({id}:{id:string},tx:Db){
  await tx`INSERT INTO reader_translations(article_id) VALUES(${id}) ON CONFLICT DO NOTHING`;
}

// The caller has locked the article and confirmed that this revision has been replaced.
// A paused job may have several useful answers, but no worker will select its old revision again.
async function settleReplacedBody(tx:Db,articleId:string,revision:number){
  const received=await tx`SELECT id FROM receipts WHERE service='llm' AND subject=${'article:'+articleId+'@'+revision}
    AND purpose IN ('translate_body','review_body') AND status='received' ORDER BY id FOR UPDATE`;
  for(const row of received)await completeReceipt(tx,row.id);
}

export async function captureTranslation(capture:MaterialCapture,tx:Db){
  const [prior]=await tx`UPDATE reader_translations t SET body_revision=${capture.bodyRevision},source_html=${capture.bodyHtml},body_html=NULL,
    status='pending',complete=false,attempts=0,error=NULL,updated_at=now()
    FROM reader_translations previous
    WHERE t.article_id=${capture.articleId} AND previous.article_id=t.article_id
      AND (t.body_revision IS DISTINCT FROM ${capture.bodyRevision} OR t.source_html IS DISTINCT FROM ${capture.bodyHtml})
    RETURNING previous.body_revision`;
  if(prior?.body_revision!=null&&prior.body_revision!==capture.bodyRevision)
    await settleReplacedBody(tx,capture.articleId,prior.body_revision);
}
export async function publicationTranslation(input:PublishedBodyInput){
  const [row]=await sql`SELECT body_html,complete FROM reader_translations WHERE article_id=${input.articleId}
    AND body_revision=${input.bodyRevision} AND source_html=${input.html} AND status IN ('translated','partial')`;
  return row?.body_html?{html:String(row.body_html),complete:Boolean(row.complete)}:null;
}

export async function translatePending(started=Date.now(),durationMs=240_000){
  if(process.env.MODEL_CALLS_ENABLED!=='true')return {done:0};
  let done=0;
  const checks:Array<{articleId:string;revision:number;total:number;items:{segment:number;kind:Finding['kind']}[]}>=[];
  const rows=await sql`SELECT t.article_id,t.body_revision,t.source_html,a.language FROM reader_translations t
    JOIN articles a ON a.id=t.article_id WHERE a.deleted_at IS NULL AND t.status='pending' AND t.source_html IS NOT NULL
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
    let model:string|null=null;
    try{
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
      const published=await sql.begin(async tx=>{
        // Match the article -> translation lock order used by material capture.
        const [current]=await tx`SELECT id FROM articles WHERE id=${articleId} AND body_revision=${revision} AND body_html=${source} FOR UPDATE`;
        // 旧修订已经被替换，结清该批回执。当前修订失去许可时则保留已收到的答复等待恢复。
        for(const id of new Set(result.receiptIds))await completeReceipt(tx,id);
        if(!current)return false;
        await assertBodyEligible(tx,articleId,revision);
        const saved=await tx`UPDATE reader_translations SET body_html=${result.segments?result.html:null},complete=${result.complete},
          status=${result.segments?(result.complete?'translated':'partial'):'skipped'},model=${model},error=NULL,updated_at=now()
          WHERE article_id=${articleId} AND body_revision=${revision} AND source_html=${source} AND status='pending' RETURNING article_id`;
        if(saved.length)await refreshReading(tx,articleId);
        if(saved.length)await emit('articleChanged',{id:articleId,kind:'body',reason:'body translation'},tx);
        return !!saved.length;
      });
      if(!published)continue;
      // job_runs 仅记录最终译文中尚存的疑点位置，便于人工核对，不记录原文或译文。
      if(result.checks.length)checks.push({articleId,revision,total:result.checks.length,items:result.checks.slice(0,12)});
      done++;
    }catch(error){
      // The response can arrive after capture has already checked for received drafts. A later
      // batch may then stop before translateHtml returns its receipt IDs (including on a budget stop).
      if(model&&await sql.begin(async tx=>{
        const [current]=await tx`SELECT body_revision FROM articles WHERE id=${articleId} FOR UPDATE`;
        if(current?.body_revision===revision)return false;
        await settleReplacedBody(tx,articleId,revision);
        return true;
      }))continue;
      if(error instanceof StaleTranslation)continue;
      const kind=failureKind(error);
      if(shutdownSignal.signal.aborted||['off','budget','busy','outage'].includes(kind))break;
      if(kind==='unknown')continue;
      await sql`UPDATE reader_translations SET attempts=attempts+1,status=CASE WHEN attempts+1>=3 THEN 'failed' ELSE 'pending' END,
        error=${(error instanceof Error?error.message:String(error)).slice(0,300)},updated_at=now()
        WHERE article_id=${articleId} AND body_revision=${revision} AND source_html=${source} AND status='pending'`;
    }
  }
  return checks.length?{done,checks}:{done};
}
