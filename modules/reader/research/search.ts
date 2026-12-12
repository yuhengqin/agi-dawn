import {z} from 'zod';
import {withSearchSlot} from '@agidawn/backend/publication/pool';
import {withCustomPlans} from '@agidawn/backend/db';
import {shutdownSignal} from '@agidawn/backend/lib/shutdown';
import type {ResearchRef,ResearchResults} from '../contracts.ts';
import {currentSearchDocument,fragments,readDocuments,resolveEvidence} from './documents.ts';
import {queries,relevance,type Query} from './rank.ts';
import {EncoderFailure,localModelAvailable,dimensions} from './local.ts';

export const questionText=z.string().trim().min(2).max(300).refine(text=>!/[\0\r\n]/.test(text));
const schema=z.object({question:questionText,scope:z.enum(['all','articles','notes']).default('all'),
  excludeArticle:z.string().regex(/^[\w-]{1,80}$/).optional()}).strict();
type Candidate=ResearchRef & {dedup:string;score:number;revision:number;discovered:number;captured:number};
const compare=(a:Candidate,b:Candidate)=>b.score-a.score||b.revision-a.revision
  ||b.discovered-a.discovered||b.captured-a.captured||a.key.localeCompare(b.key);

export async function research(input:unknown,signal?:AbortSignal):Promise<ResearchResults>{
  const request=schema.parse(input);
  const stop=signal?AbortSignal.any([signal,shutdownSignal.signal]):shutdownSignal.signal;
  return withSearchSlot(async()=>{
    stop.throwIfAborted();
    let model:ResearchResults['model']=localModelAvailable()?'local':'absent';
    const [query]=await queries([request.question],model==='local',stop).catch(error=>{
      stop.throwIfAborted();
      if(!(error instanceof EncoderFailure))throw error;
      model='failed';return queries([request.question],false);
    });
    stop.throwIfAborted();
    return scan(request,query!,model,stop);
  });
}

function scan({scope,excludeArticle}:z.infer<typeof schema>,query:Query,model:ResearchResults['model'],stop:AbortSignal){
  return withCustomPlans(async db=>{
    let total=0,indexed=0;
    const candidates:Candidate[]=[];
    // Keep the best evidence for each source, not a second copy of the entire library in API memory.
    for await(const rows of readDocuments(db,{scope}).cursor(32)){
      stop.throwIfAborted();
      for(const row of rows){
        if(row.article_id===excludeArticle||!currentSearchDocument(row))continue;
        const parts=fragments(row),vectors=row.vectors?.length===parts.length*dimensions?row.vectors:null;
        total+=parts.length;if(vectors)indexed+=parts.length;
        let best=0,at=0;
        for(const [i,part] of parts.entries()){
          const score=relevance(query,part.text,vectors,i);
          if(score>best){best=score;at=i;}
        }
        if(best)candidates.push({
          key:row.document_key,fingerprint:row.fingerprint,part:at,score:best,
          dedup:row.article_id+'\n'+parts[at]!.text,revision:row.revision??0,
          discovered:row.discovered_at.getTime(),captured:row.captured?.getTime()??0,
        });
      }
    }
    const refs:ResearchRef[]=[],seen=new Set<string>();
    for(const item of candidates.sort(compare)){
      if(seen.has(item.dedup))continue;
      seen.add(item.dedup);
      refs.push(item);
      if(refs.length===30)break;
    }
    // Only finalists need frozen metadata. Recheck mutable evidence after the cursor has closed.
    stop.throwIfAborted();
    const items=(await resolveEvidence(db,refs)).filter(item=>item!==null);
    return {items,total,indexed,model};
  });
}
