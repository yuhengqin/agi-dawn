// Local diagnostics. Only aggregate counts and bounded, non-content identifiers may leave this process.
import {sql,closeDb,type Tx} from '@agidawn/backend/db';
import {installModules} from '@agidawn/backend/modules';
import {SERVER_MODULES} from '@agidawn/site/modules/server';
import {READER_FROM,readerBodyAllowed,readerVisible} from '@agidawn/backend/publication/access';
import {readerTranslationJoin} from '@agidawn/backend/publication/items';
import {readingJoin} from '@agidawn/backend/publication/reading-projection';
import type {SearchSql} from '@agidawn/backend/publication/search-text';
import {awaitingRelease} from '@agidawn/backend/providers/receipts';
import {withOutline} from '@agidawn/backend/content/outline';
import {currentArchiveSummary} from '../modules/reader/archive/snapshots.ts';
import {positionBodyKey} from '../modules/reader/positions.ts';
import {researchFingerprint} from '../modules/reader/research/documents.ts';
import {dimensions} from '../modules/reader/research/local.ts';

type Finding={code:string;message:string;count:number;examples:string[]};
type Position={article:string;snapshotArticle:string;hash:string;anchor:string|null;formatVersion:number;bodyHtml:string|null};

async function checkPositions(tx:Tx){
  const examples:string[]=[];
  let count=0;
  // Old versions are legitimate. Compare with the saved snapshot, not the current article.
  for await(const batch of tx<Position[]>`
    SELECT p.article_id AS article,r.article_id AS "snapshotArticle",p.body_hash AS hash,p.anchor,
      r.format_version AS "formatVersion",r.data->>'bodyHtml' AS "bodyHtml"
    FROM reader_positions p JOIN reader_snapshots r ON r.id=p.snapshot_id ORDER BY p.article_id,p.body_hash`.cursor(32)){
    for(const row of batch){
      if(row.article===row.snapshotArticle&&row.bodyHtml&&row.hash===positionBodyKey({...row,bodyHtml:row.bodyHtml})
        &&(!row.anchor||withOutline(row.bodyHtml).outline.some(h=>h.id===row.anchor)))continue;
      count++;
      if(examples.length<10)examples.push(row.article);
    }
  }
  return {count,examples};
}

export async function checkReaderConsistency(){
  return sql.begin('isolation level repeatable read read only',async tx=>{
    const errors:Finding[]=[],review:Finding[]=[];
    async function check(list:Finding[],code:string,message:string,query:SearchSql){
      const rows=await tx<{id:string|null;total:number}[]>`
        SELECT id,count(*) OVER() AS total FROM (${query}) problems ORDER BY id LIMIT 10`;
      if(rows.length)list.push({code,message,count:rows[0]!.total,examples:rows.flatMap(row=>row.id===null?[]:[row.id])});
    }
    const {counts,missing}=await currentArchiveSummary(tx);
    if(counts.unmatched)review.push({code:'missing-snapshot',message:'当前正文未匹配到归档，请核对修订与来源变化。',count:counts.unmatched,examples:missing});
    const positions=await checkPositions(tx);
    if(positions.count)errors.push({code:'position',message:'阅读位置与保存的文章、正文或章节不符。',...positions});
    await check(errors,'translation-shape','标记为有译文的记录缺少原文、修订或译文。',tx`
      SELECT article_id AS id FROM reader_translations WHERE status IN ('translated','partial')
        AND (body_revision IS NULL OR nullif(btrim(source_html),'') IS NULL OR nullif(btrim(body_html),'') IS NULL)`);
    await check(review,'translation-revision','已保存的正文译文不适用于当前原文，读取时会被排除。',tx`
      SELECT t.article_id AS id FROM reader_translations t JOIN articles a ON a.id=t.article_id
      WHERE t.status IN ('translated','partial') AND (t.body_revision IS DISTINCT FROM a.body_revision OR t.source_html IS DISTINCT FROM a.body_html)`);
    await check(review,'metadata-revision','当前公开标题或摘要已改变，旧译文不可复用。',tx`
      SELECT p.article_id AS id ${READER_FROM} JOIN reader_metadata_translations m ON m.article_id=p.article_id
      WHERE ${readerVisible} AND m.status='translated'
        AND (m.source_title IS DISTINCT FROM p.title OR m.source_summary IS DISTINCT FROM p.summary)`);
    await check(review,'publication-source','公开列表来源与保存正文来源不同，请核对全文许可。',tx`
      SELECT p.article_id AS id ${READER_FROM} WHERE ${readerVisible} AND p.source_id<>a.source_id`);
    await check(review,'reading-projection','允许展示的正文缺少当前阅读索引，查询需要实时计算。',tx`
      SELECT p.article_id AS id ${READER_FROM} ${readerTranslationJoin()} ${readingJoin}
      WHERE ${readerVisible} AND ${readerBodyAllowed} AND a.body_html IS NOT NULL AND reading.article_id IS NULL`);
    await check(errors,'research-index','检索索引含无效分段、错误向量长度或可变材料的正文副本。',tx`
      SELECT NULL::text AS id FROM reader_research_index i
      WHERE octet_length(vectors)%${dimensions}<>0 OR CASE
        WHEN document_key NOT LIKE 'archive:%' THEN passages IS NOT NULL
        WHEN jsonb_typeof(passages) IS DISTINCT FROM 'array' THEN true
        ELSE octet_length(vectors)<>jsonb_array_length(passages)::bigint*${dimensions} END`);
    await check(review,'snapshot-index','归档段落索引缺失或等待更新，仍可按文字查询。',tx`
      SELECT r.article_id AS id FROM reader_snapshots r LEFT JOIN reader_research_index i
        ON i.document_key='archive:'||r.id AND i.fingerprint=${researchFingerprint(tx`r.representation_hash`)}
      WHERE i.document_key IS NULL`);
    await check(errors,'private-index','划线或笔记索引已脱离对应记录的当前版本。',tx`
      SELECT NULL::text AS id FROM reader_research_index i
      LEFT JOIN reader_notes n ON i.document_key='note:'||n.article_id
      LEFT JOIN reader_annotations m ON i.document_key='mark:'||m.id
      WHERE (i.document_key LIKE 'note:%' OR i.document_key LIKE 'mark:%')
        AND i.fingerprint IS DISTINCT FROM ${researchFingerprint(tx`coalesce(n.version,m.version)::text`)}`);
    await check(errors,'research-passage','专题线索超出归档段落范围。',tx`
      SELECT r.article_id AS id FROM reader_question_inbox q JOIN reader_snapshots r ON r.id=q.snapshot_id
      JOIN reader_research_index i ON i.document_key='archive:'||r.id AND i.fingerprint=${researchFingerprint(tx`r.representation_hash`)}
      WHERE CASE WHEN jsonb_typeof(i.passages)='array' THEN q.passage>=jsonb_array_length(i.passages) ELSE false END`);
    // A response rejected by business validation leaves the paid attempt received, with a failed receipt.
    await check(errors,'receipt-attempt','请求回执与末次尝试的编号、服务或状态不符。',tx`
      SELECT r.id::text AS id FROM receipts r
      LEFT JOIN LATERAL (SELECT attempt,status,service FROM receipt_attempts
        WHERE receipt_id=r.id ORDER BY attempt DESC LIMIT 1) a ON true
      WHERE r.origin='live' AND (a.attempt IS DISTINCT FROM greatest(r.attempts,1) OR a.service<>r.service OR
        CASE r.status WHEN 'completed' THEN a.status<>'received'
          WHEN 'failed' THEN a.status NOT IN ('received','failed') ELSE a.status<>r.status END)`);
    await check(review,'receipt-unknown','付费请求结果仍不确定，保持既有回执恢复流程。',tx`
      SELECT r.id::text AS id FROM receipts r WHERE ${awaitingRelease(tx`r`)}`);
    const [queue]=await tx`SELECT to_regclass('pgboss.job') IS NOT NULL AS ready`;
    if(queue!.ready)await check(review,'job-expired','任务仍在执行，已超过该任务的有效时长。',tx`
      SELECT id::text AS id FROM pgboss.job WHERE state='active' AND started_on+expire_seconds*interval '1 second'<now()`);
    const usage=await tx`SELECT b.service,b.per_day AS "dailyLimit",count(a.id)::int AS "attempts24h"
      FROM budgets b LEFT JOIN receipt_attempts a ON a.service=b.service AND a.origin='live' AND a.started_at>now()-interval '1 day'
      GROUP BY b.service,b.per_day ORDER BY b.service`;
    return {errors,review,queueAvailable:queue!.ready,usage:Array.from(usage)};
  });
}

if(import.meta.main){
  installModules(SERVER_MODULES);
  try{
    const report=await checkReaderConsistency();
    console.log(JSON.stringify(report,null,2));
    if(report.errors.length)process.exitCode=2;
  }catch(error){
    const code=(error as {code?:string}).code;
    console.error('一致性检查未完成。请核对数据库连接、权限和迁移状态。',code&&/^[A-Z0-9_]+$/.test(code)?code:'');
    process.exitCode=1;
  }finally{await closeDb();}
}
