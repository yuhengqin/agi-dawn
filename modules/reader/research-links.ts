import type {ResearchHit,ResearchRef} from './contracts.ts';

export const refKey=(ref:ResearchRef)=>ref.key+':'+ref.fingerprint+':'+ref.part;
export const asRef=({key,fingerprint,part}:ResearchRef)=>({key,fingerprint,part});

export function evidencePath(hit:ResearchHit){
  if(hit.field==='archive')return '/admin/reader/snapshots/'+encodeURIComponent(hit.key.slice('archive:'.length))+
    (hit.block===null?'':'#research-block-'+hit.block);
  return '/admin/reader/articles/'+encodeURIComponent(hit.articleId)+'#excerpt:'+refKey(hit);
}
