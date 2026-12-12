import {z} from 'zod';
import {withSearchCapacity} from '@agidawn/backend/publication/pool';
import type {ResearchHit,ResearchResults} from '../contracts.ts';
import {fragments,readDocuments,evidence} from './documents.ts';
import {queries,relevance} from './rank.ts';
import {EncoderFailure,localModelAvailable,dimensions} from './local.ts';

export const questionText=z.string().trim().min(2).max(300).refine(text=>!/[\0\r\n]/.test(text));
const schema=z.object({question:questionText,scope:z.enum(['all','articles','notes']).default('all'),
  excludeArticle:z.string().regex(/^[\w-]{1,80}$/).optional()}).strict();
type Candidate={hit:ResearchHit;score:number};
const compare=(a:Candidate,b:Candidate)=>b.score-a.score||(b.hit.revision??0)-(a.hit.revision??0)
  ||b.hit.discoveredAt.localeCompare(a.hit.discoveredAt)||a.hit.key.localeCompare(b.hit.key)||a.hit.part-b.hit.part;

export async function research(input:unknown):Promise<ResearchResults>{
  const {question,scope,excludeArticle}=schema.parse(input);
  return withSearchCapacity(async db=>{
    let model:ResearchResults['model']=localModelAvailable()?'local':'absent';
    const [query]=await queries([question],model==='local').catch(error=>{
      if(!(error instanceof EncoderFailure))throw error;
      model='failed';return queries([question],false);
    });
    let total=0,indexed=0;
    const candidates:Candidate[]=[];
    // Keep the best evidence for each source, not a second copy of the entire library in API memory.
    for await(const rows of readDocuments(db,{scope}).cursor(32)){
      for(const row of rows){
        if(row.article_id===excludeArticle)continue;
        const parts=fragments(row),vectors=row.vectors?.length===parts.length*dimensions?row.vectors:null;
        total+=parts.length;if(vectors)indexed+=parts.length;
        let best=0,at=0;
        for(const [i,part] of parts.entries()){
          const score=relevance(query!,part.text,vectors,i);
          if(score>best){best=score;at=i;}
        }
        if(best)candidates.push({hit:evidence(row,at,parts[at]!),score:best});
      }
    }
    const items:ResearchHit[]=[],seen=new Set<string>();
    for(const {hit} of candidates.sort(compare)){
      const key=hit.articleId+'\n'+hit.text;
      if(seen.has(key))continue;
      seen.add(key);
      items.push(hit);
      if(items.length===30)break;
    }
    return {items,total,indexed,model};
  });
}
