import {z} from 'zod';
import {sql,type Db} from '@agidawn/backend/db';
import {audit,Conflict} from '@agidawn/backend/audit';
import {researchFields,type ResearchQuestion,type ResearchRef,type ResearchWorkspace,type ResearchHit,type ResearchHome,type QuestionListEntry} from '../contracts.ts';
import {config} from '@agidawn/backend/config';
import {beijingDate,beijingTime} from '@agidawn/contracts/time';
import {markdownText} from '../markdown.ts';
import {evidencePath,refKey} from '../research-links.ts';
import {answerModelAvailable,localModelAvailable} from './local.ts';
import {questionText} from './search.ts';
import {evidence,fragments,readDocuments,reference,resolveEvidence} from './documents.ts';

const create=z.object({question:questionText}).strict();
const change=z.object({
  expectedVersion:z.int().positive(),memo:z.string().max(20_000).refine(value=>!value.includes('\0')).optional(),
  tracking:z.boolean().optional(),pins:z.array(reference).max(100).optional(),read:z.array(z.string().min(1).max(80)).min(1).max(50).optional(),
}).strict().refine(value=>Object.keys(value).length>1);
const stale=()=>new Conflict('专题已在其他窗口更新，请重新载入后核对。');
const missing=()=>Object.assign(new Error('找不到这个研究专题。'),{statusCode:404});

interface Row {id:string;question:string;memo:string;version:number;tracking:boolean;pins:ResearchRef[];created_at:Date;updated_at:Date;unread:number}
const unread=sql`(SELECT count(*)::integer FROM reader_question_inbox i JOIN reader_snapshots r ON r.id=i.snapshot_id JOIN articles a ON a.id=r.article_id WHERE a.deleted_at IS NULL AND i.question_id=q.id AND i.seen_at IS NULL) AS unread`;
const question=(row:Row):ResearchQuestion=>({
  id:row.id,question:row.question,memo:row.memo,tracking:row.tracking,pins:row.pins,
  version:row.version,createdAt:row.created_at.toISOString(),updatedAt:row.updated_at.toISOString(),unread:row.unread,
});

export async function listQuestions(){
  return sql<QuestionListEntry[]>`SELECT id,question,tracking,jsonb_array_length(pins) AS "pinCount",${unread}
    FROM reader_questions q ORDER BY tracking DESC,updated_at DESC,id`;
}
export async function researchHome(input:unknown):Promise<ResearchHome>{
  const {article}=z.object({article:z.string().regex(/^[\w-]{1,80}$/).optional()}).strict().parse(input);
  const [questions,latest]=await Promise.all([listQuestions(),sql`SELECT a.id,coalesce(p.title,a.title) AS title,s.name AS source,a.discovered_at
    FROM articles a JOIN sources s ON s.id=a.source_id LEFT JOIN publications p ON p.article_id=a.id
    WHERE a.deleted_at IS NULL ORDER BY (a.id=${article??null}) DESC,a.discovered_at DESC,a.id DESC LIMIT 6`]);
  return {questions,local:localModelAvailable(),answers:answerModelAvailable(),recent:latest.map(row=>({
    articleId:row.id,title:row.title,source:row.source,discoveredAt:row.discovered_at.toISOString(),
  }))};
}

async function workspace(db:Db,id:string):Promise<ResearchWorkspace>{
  const [row]=await db<Row[]>`SELECT q.*,${unread} FROM reader_questions q WHERE q.id=${id}`;
  if(!row)throw missing();
  const pinned=await resolveEvidence(db,row.pins);
  const incoming=await db<{snapshot_id:string;passage:number}[]>`SELECT i.snapshot_id,i.passage
    FROM reader_question_inbox i JOIN reader_snapshots r ON r.id=i.snapshot_id
    JOIN articles a ON a.id=r.article_id WHERE a.deleted_at IS NULL AND i.question_id=${id} AND i.seen_at IS NULL ORDER BY r.created_at DESC,i.snapshot_id LIMIT 50`;
  const inbox:ResearchHit[]=[];
  if(incoming.length){
    const keys=incoming.map(hit=>'archive:'+hit.snapshot_id);
    const rows=await readDocuments(db,{keys});
    for(const [i,entry] of incoming.entries()){
      const doc=rows.find(candidate=>candidate.document_key===keys[i]);
      const part=doc&&fragments(doc)[entry.passage];
      if(!doc||!part)throw new Error('Missing tracked archive passage');
      inbox.push(evidence(doc,entry.passage,part));
    }
  }
  return {question:question(row),pinned,inbox};
}
export function readQuestion(id:string){
  return sql.begin('isolation level repeatable read read only',tx=>workspace(tx,z.uuid().parse(id)));
}

export async function addQuestion(input:unknown,actor:string){
  const {question}=create.parse(input);
  return sql.begin(async tx=>{
    const [row]=await tx`INSERT INTO reader_questions(question) VALUES(${question}) ON CONFLICT DO NOTHING RETURNING id`;
    if(!row)throw new Conflict('已经保存了这个问题，请重新载入专题列表。');
    await audit(actor,'reader.question.add','reader-question:'+row.id,null,null,{version:1},{db:tx});
    return workspace(tx,row.id);
  });
}
export async function exportQuestion(id:string){
  const {question,pinned}=await readQuestion(id);
  const sections=['# '+markdownText(question.question),'## 已保存的专题笔记',question.memo.trim()?question.memo:'（暂无笔记）','## 收录材料'];
  for(const [i,hit] of pinned.entries()){
    if(!hit){sections.push((i+1)+'. 来源已更新或不可用，请重新核对。');continue;}
    const link=new URL(evidencePath(hit),config.siteUrl).href;
    const revision=hit.revision===null?'':' · 正文修订 '+hit.revision;
    const archive=hit.archivedAt?' · 归档于 '+beijingDate(hit.archivedAt)+' '+beijingTime(hit.archivedAt):'';
    const credit=[hit.source,hit.author].filter((value):value is string=>!!value).map(markdownText).join(' · ');
    sections.push('### '+(i+1)+'. ['+markdownText(hit.title)+'](<'+link+'>)',
      credit+' · '+researchFields[hit.field]+revision+archive,
      hit.text.split('\n').map(line=>'> '+markdownText(line)).join('\n'));
  }
  return sections.join('\n\n')+'\n';
}

export async function updateQuestion(id:string,input:unknown,actor:string){
  const patch=change.parse(input);
  return sql.begin(async tx=>{
    const [before]=await tx<Row[]>`SELECT * FROM reader_questions WHERE id=${z.uuid().parse(id)} FOR UPDATE`;
    if(!before)throw missing();
    if(before.version!==patch.expectedVersion)throw stale();
    if(patch.pins){
      const old=new Set(before.pins.map(refKey));
      if(new Set(patch.pins.map(refKey)).size!==patch.pins.length)throw new Conflict('同一段材料只能收录一次。');
      const added=patch.pins.filter(ref=>!old.has(refKey(ref)));
      const hits=await resolveEvidence(tx,added);
      const ids=[...new Set(hits.flatMap(hit=>hit?[hit.articleId]:[]))];
      if(hits.some(hit=>!hit)||ids.length&&(await tx`SELECT id FROM articles WHERE id=ANY(${ids}::text[]) AND deleted_at IS NULL ORDER BY id FOR SHARE`).length!==ids.length)
        throw new Conflict('来源已更新，请重新检索并核对摘录。');
    }
    if(patch.read){
      const seen=await tx`UPDATE reader_question_inbox SET seen_at=now() WHERE question_id=${id}
        AND snapshot_id=ANY(${patch.read}::text[]) AND seen_at IS NULL RETURNING snapshot_id`;
      if(seen.length!==patch.read.length)throw stale();
    }
    await tx`UPDATE reader_questions SET version=version+1,updated_at=now(),memo=${patch.memo??before.memo},
      tracking_since=CASE WHEN NOT tracking AND ${patch.tracking===true} THEN now() ELSE tracking_since END,
      tracking=${patch.tracking??before.tracking},pins=${tx.json((patch.pins??before.pins) as never)} WHERE id=${id}`;
    await audit(actor,'reader.question.update','reader-question:'+id,null,{version:before.version},{version:before.version+1},{db:tx});
    return workspace(tx,id);
  });
}
