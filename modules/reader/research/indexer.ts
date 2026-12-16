import {sql,type Tx} from '@agidawn/backend/db';
import {shutdownSignal} from '@agidawn/backend/lib/shutdown';
import {readDocuments,fieldOf,fragments,type DocumentRow} from './documents.ts';
import {queries,relevance,type Query} from './rank.ts';
import {dimensions,encode,EncoderFailure,localModelAvailable} from './local.ts';
import type {Fragment} from './passages.ts';

interface Watch {id:string;question:string;tracking_since:Date}
async function notify(tx:Tx,row:DocumentRow,parts:Fragment[],vectors:Buffer|null,watches:Watch[],questions:Query[]){
  if(fieldOf(row)!=='archive'||!row.captured||!watches.length)return 0;
  let inserted=0;
  const snapshot=row.document_key.slice('archive:'.length);
  const [prior]=await tx`SELECT previous.id,previous.body_revision FROM reader_snapshots r
    JOIN reader_snapshots previous ON previous.article_id=r.article_id
      AND (previous.created_at,previous.id)<(r.created_at,r.id)
    WHERE r.id=${snapshot} ORDER BY previous.created_at DESC,previous.id DESC LIMIT 1`;
  if(prior?.body_revision===row.revision)return 0;
  const [earlier]=prior?await readDocuments(tx,{keys:['archive:'+prior.id]}):[];
  const unchanged=new Set(earlier?fragments(earlier).map(part=>part.text):[]);
  for(const [i,watch] of watches.entries()){
    if(row.captured<watch.tracking_since)continue;
    let best=0,at=0;
    for(const [index,part] of parts.entries()){
      if(unchanged.has(part.text))continue;
      const score=relevance(questions[i]!,part.text,vectors,index,true);
      if(score>best){best=score;at=index;}
    }
    if(!best)continue;
    const result=await tx`INSERT INTO reader_question_inbox(question_id,snapshot_id,passage)
      SELECT q.id,r.id,${at} FROM reader_questions q JOIN reader_snapshots r ON r.id=${snapshot}
      WHERE q.id=${watch.id} AND q.tracking AND r.created_at>q.tracking_since
      ON CONFLICT DO NOTHING RETURNING question_id`;
    inserted+=result.length;
  }
  return inserted;
}

/** Bound each worker turn. Encoding is local and happens outside the write transaction. */
export async function indexResearch(){
  const local=localModelAvailable();
  const waiting=await readDocuments(sql,{pending:local?'model':'text'});
  if(!waiting.length)return {indexed:0,matched:0};
  const batch:Array<{row:DocumentRow;parts:Fragment[]}>=[],lines:string[]=[];
  for(const row of waiting){
    const parts=fragments(row);
    if(lines.length&&lines.length+parts.length>128)break;
    batch.push({row,parts});
    for(const part of parts)lines.push(part.text);
  }
  const watches=await sql<Watch[]>`SELECT id,question,tracking_since FROM reader_questions WHERE tracking
    AND tracking_since<${new Date(1+Math.max(0,...batch.map(({row})=>fieldOf(row)==='archive'&&row.captured?+row.captured:0)))}`;
  const phrases=watches.map(watch=>watch.question);
  let questions:Query[],vectors:Buffer|null=null,failure:EncoderFailure|undefined;
  try{
    questions=await queries(phrases,local);
    if(local){
      const buffers:Buffer[]=[];
      for(let start=0;start<lines.length;start+=128){
        shutdownSignal.signal.throwIfAborted();
        buffers.push(await encode(lines.slice(start,start+128),'passage'));
      }
      vectors=Buffer.concat(buffers);
    }
  }catch(error){
    if(!(error instanceof EncoderFailure)||shutdownSignal.signal.aborted)throw error;
    // Commit text first so a broken model cannot block new matches or starve the backlog.
    // Null vectors remain eligible for a later semantic pass; the inbox is idempotent.
    questions=await queries(phrases,false);
    failure=error;
  }
  const result=await sql.begin(async tx=>{
    let indexed=0,matched=0,offset=0;
    // Writers invalidate vectors while holding the same rows. A concurrent edit must either
    // precede this signature check or remove the vectors after this transaction commits.
    const ids=[...new Set(batch.map(({row})=>row.article_id))];
    await tx`SELECT id FROM articles WHERE id=ANY(${ids}::text[]) ORDER BY id FOR SHARE`;
    const notes=batch.filter(({row})=>fieldOf(row)==='note').map(({row})=>row.article_id);
    const marks=batch.filter(({row})=>fieldOf(row)==='mark').map(({row})=>row.document_key.slice('mark:'.length));
    if(notes.length)await tx`SELECT article_id FROM reader_notes WHERE article_id=ANY(${notes}::text[]) ORDER BY article_id FOR SHARE`;
    if(marks.length)await tx`SELECT id FROM reader_annotations WHERE id=ANY(${marks}::uuid[]) ORDER BY id FOR SHARE`;
    const live=await readDocuments(tx,{keys:batch.map(({row})=>row.document_key)});
    for(const {row,parts} of batch){
      const end=offset+parts.length*dimensions,bytes=vectors?.subarray(offset,end)??null;
      offset=end;
      if(!live.some(item=>item.document_key===row.document_key&&item.fingerprint===row.fingerprint))continue;
      const stored=await tx`INSERT INTO reader_research_index (document_key,fingerprint,passages,vectors)
        VALUES (${row.document_key},${row.fingerprint},${fieldOf(row)==='archive'?tx.json(parts):null},${bytes})
        ON CONFLICT (document_key) DO UPDATE SET fingerprint=EXCLUDED.fingerprint,passages=EXCLUDED.passages,vectors=EXCLUDED.vectors
        WHERE reader_research_index.fingerprint<>EXCLUDED.fingerprint
          OR (reader_research_index.vectors IS NULL AND EXCLUDED.vectors IS NOT NULL) RETURNING document_key`;
      if(!stored.length)continue;
      indexed++;
      matched+=await notify(tx,row,parts,bytes,watches,questions);
    }
    return {indexed,matched};
  });
  if(failure)throw failure;
  return result;
}
