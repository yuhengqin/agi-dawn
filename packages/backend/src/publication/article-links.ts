import * as cheerio from 'cheerio';
import {identityKeyForUrl} from '../lib/url.ts';
import {sha256} from '../lib/ids.ts';

/** Read rendered article links only. Never fetch a destination or index text from another page. */
export function referenceKeys(html:string,base:string){
  const keys=new Set<string>();
  if(!html.includes('href'))return [];
  const $=cheerio.load(html,null,false);
  $('pre,code,script,style,nav,[hidden],[aria-hidden="true"]').remove();
  const page=identityKeyForUrl(base,{keepFragment:true});
  for(const anchor of $('a[href]').toArray()){
    const raw=anchor.attribs.href!.trim();
    if(!raw||raw.startsWith('#')||!URL.canParse(raw,base))continue;
    const url=new URL(raw,base);
    if(!/^https?:$/.test(url.protocol)||url.username||url.password)continue;
    const target=identityKeyForUrl(url.href,{keepFragment:true});
    if(!target||target===page)continue;
    keys.add(target);
    // Ordinary pages ignore section fragments. A source with per-section identities matches
    // the exact fragment above and cannot match a different section of that page.
    keys.add(identityKeyForUrl(url.href)!);
    if(keys.size>=512)break;
  }
  return [...keys];
}

export function linkIndex(html:string,base:string,revision:string){
  return {revision,targets:referenceKeys(html,base).map(key=>sha256(key))};
}
