import {z} from 'zod';
import {sql,type Tx} from '@agidawn/backend/db';
import {Conflict} from '@agidawn/backend/audit';
import {config} from '@agidawn/backend/config';
import {sha256,stableJson} from '@agidawn/backend/lib/ids';
import {READER_FROM,readerBodyAllowed,readerVisible} from '@agidawn/backend/publication/access';
import type {ResearchMaterial,ResearchProgress,ResearchRef} from '../contracts.ts';
import {evidencePath} from '../research-links.ts';
import {currentSearchDocument,evidence,fragments,readDocuments} from './documents.ts';

const windowSize=50;
async function leads(tx:Tx,id:string,seen:boolean){
  const items=await tx<{key:string;part:number;total:number}[]>`
    SELECT 'archive:'||i.snapshot_id AS key,i.passage AS part,count(*) OVER() AS total
    FROM reader_question_inbox i JOIN reader_snapshots r ON r.id=i.snapshot_id
    JOIN articles a ON a.id=r.article_id WHERE a.deleted_at IS NULL AND i.question_id=${id} AND (i.seen_at IS NOT NULL)=${seen}
    ORDER BY i.seen_at DESC,r.created_at DESC,i.snapshot_id LIMIT ${windowSize}`;
  return {items,more:(items[0]?.total??0)-items.length};
}

export async function readProgress(id:string):Promise<ResearchProgress>{
  const topic=z.uuid().parse(id);
  return sql.begin('isolation level repeatable read read only',async tx=>{
    // Do not load the memo, draft, highlights, or notes into the agent's evidence set.
    const [row]=await tx<{question:string;version:number;pins:ResearchRef[]}[]>`
      SELECT question,version,pins FROM reader_questions WHERE id=${topic}`;
    if(!row)throw Object.assign(new Error('找不到这个研究专题。'),{statusCode:404});
    const incoming=await leads(tx,topic,false),seen=await leads(tx,topic,true);
    const pins=row.pins.filter(pin=>/^(?:archive|translation|article):/.test(pin.key));
    const keys=[...new Set([...pins,...seen.items,...incoming.items].map(ref=>ref.key))];
    const materials:ResearchMaterial[]=[];
    let unavailable=0;
    if(keys.length){
      const rows=await readDocuments(tx,{keys,scope:'articles'});
      const ids=[...new Set(rows.map(r=>r.article_id))];
      // A private pin can still refer to a withdrawn or superseded original. Only export
      // currently visible material. Keep the private, version-specific link for verification.
      const visible=await tx<{id:string;full:boolean}[]>`
        SELECT a.id,(${readerBodyAllowed} AND a.body_status='ok' AND a.body_html IS NOT NULL) AS full
        ${READER_FROM} WHERE ${readerVisible} AND p.source_id=a.source_id AND a.id=ANY(${ids}::text[])`;
      const allowed=new Map(visible.map(r=>[r.id,r.full]));
      const docs=new Map(rows.filter(r=>allowed.has(r.article_id)&&(r.document_key.startsWith('article:')||
        (allowed.get(r.article_id)&&currentSearchDocument(r)))).map(r=>[r.document_key,{row:r,parts:fragments(r)}]));
      const known=new Map<string,number>();
      function add(group:ResearchMaterial['group'],refs:{key:string;part:number;fingerprint?:string}[]){
        for(const ref of refs){
          const doc=docs.get(ref.key),part=doc?.parts[ref.part];
          if(!doc||!part||(ref.fingerprint!==undefined&&ref.fingerprint!==doc.row.fingerprint)){unavailable++;continue;}
          const hit=evidence(doc.row,ref.part,part);
          if(hit.field==='note'||hit.field==='mark')continue;
          const number=materials.length+1,sameAs=known.get(hit.text)??null;
          if(!sameAs)known.set(hit.text,number);
          materials.push({number,group,field:hit.field,source:hit.source,title:hit.title,author:hit.author,
            publishedAt:hit.publishedAt,discoveredAt:hit.discoveredAt,quote:hit.text,path:evidencePath(hit),sameAs});
        }
      }
      add('pinned',pins);
      add('seen',seen.items);
      add('incoming',incoming.items);
    }
    const data={question:row.question,version:row.version,materials,unavailable,moreIncoming:incoming.more,moreSeen:seen.more};
    return {...data,fingerprint:sha256(stableJson(data))};
  });
}

const selection=z.object({
  fingerprint:z.string().regex(/^[0-9a-f]{64}$/),
  numbers:z.array(z.int().positive()).min(1).max(100+2*windowSize).refine(list=>new Set(list).size===list.length),
}).strict();

export async function exportProgress(id:string,input:unknown){
  const {fingerprint,numbers}=selection.parse(input);
  const report=await readProgress(id);
  if(fingerprint!==report.fingerprint)throw new Conflict('专题材料已变化，请刷新后重新选择。');
  const selected=new Set(numbers);
  const materials=report.materials.filter(item=>selected.has(item.number)).map(({path,sameAs,...item})=>({
    ...item,url:new URL(path,config.siteUrl).href,sameAs:sameAs&&selected.has(sameAs)?sameAs:null,
  }));
  if(materials.length!==numbers.length)throw Object.assign(new Error('请重新选择有效的材料。'),{statusCode:400});
  return JSON.stringify({format:'agidawn-research-v1',question:report.question,materials},null,2)+'\n';
}
