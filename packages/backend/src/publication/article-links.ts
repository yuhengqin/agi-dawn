import * as cheerio from 'cheerio';
import type {AnyNode,Element} from 'domhandler';
import {parallelBlocks,type ReferenceContext} from '@agidawn/contracts/site';
import {sha256} from '../lib/ids.ts';
import {identityKeyForUrl} from '../lib/url.ts';
import {collapseWhitespace} from '../lib/text.ts';

const excluded='pre,code,script,style,nav,[hidden],[aria-hidden="true"],.katex-mathml';
const paragraph=parallelBlocks+',figure,div,section';
type Occurrence={node:Element;href:string;keys:string[];fragment:string;key:string};

// Older Ghost cards lost the distinction between the description and the credit.
// A lone line after the title needs prose cues before we include it as an excerpt.
function cardProse(line:string){
  return /[。！？…]|\p{Ll}{3,}[.!?](?:\s|$)/u.test(line)
    ||(line.match(/\p{Script=Han}/gu)?.length??0)>=8
    ||line.split(/\s+/).filter(word=>/^\p{Ll}{2,}$/u.test(word)).length>=3;
}

/** Inspect only the stored original. Fragments can be either sections or independent article identities. */
export function articleLinks(html:string,base:string,revision:number|null){
  const $=cheerio.load(html,null,false);
  const version=sha256(JSON.stringify([base,revision,html]));
  const page=identityKeyForUrl(base,{keepFragment:true});
  const links:Occurrence[]=[];
  $('a[href]').each((index,node)=>{
    const href=node.attribs.href!.trim();
    if(!href||href.startsWith('#')||$(node).closest(excluded).length||!URL.canParse(href,base))return;
    const url=new URL(href,base);
    if(!/^https?:$/.test(url.protocol)||url.username||url.password)return;
    const target=identityKeyForUrl(url.href,{keepFragment:true});
    if(!target||target===page)return;
    const keys=[...new Set([target,identityKeyForUrl(url.href)!])];
    links.push({node,href,keys,fragment:url.hash,key:sha256(version+':'+index)});
  });

  // Bookmark cards can wrap both a thumbnail and the title in separate links.
  // Collapse only an image paired with that same destination in that same figure.
  const captions=new Map<AnyNode,Set<string>>();
  for(const link of links){
    const figure=$(link.node).closest('figure')[0];
    if(!figure||!$(link.node).text().trim())continue;
    const keys=captions.get(figure)??new Set<string>();
    keys.add(link.keys[0]!);captions.set(figure,keys);
  }
  const occurrences=links.filter(link=>{
    const anchor=$(link.node),figure=anchor.closest('figure')[0];
    return !figure||!anchor.find('img').length||!!anchor.text().trim()||!captions.get(figure)?.has(link.keys[0]!);
  });
  function context(link:Occurrence):ReferenceContext{
    const anchor=$(link.node),block=anchor.closest(paragraph).first();
    // Walk the siblings along the path to the paragraph. Repeated anchor text is not a locator.
    let before='',after='',cursor=anchor;
    const text=(nodes:cheerio.Cheerio<AnyNode>)=>{
      const copy=nodes.clone();
      copy.find('br').replaceWith(' ');
      copy.find('script,style,[hidden],[aria-hidden="true"],.katex-mathml').remove();
      return copy.not('script,style,[hidden],[aria-hidden="true"],.katex-mathml').text();
    };
    while(block.length&&cursor[0]!==block[0]){
      const parent=cursor.parent(),siblings=parent.contents(),i=siblings.toArray().indexOf(cursor[0]!);
      if(i<0)break;
      before=text(siblings.slice(0,i))+before;
      after+=text(siblings.slice(i+1));
      cursor=parent;
    }
    const label=collapseWhitespace(text(anchor))||anchor.find('img').attr('alt')?.trim()||
      (anchor.find('img').length?'图片链接':'无文字链接');
    const card=block.is('figure[data-reader-card="true"] > p:first-of-type');
    if(card&&!before.trim()&&!after.trim()){
      const description=block.next('p');
      const line=collapseWhitespace(text(description));
      if(line&&(description.next('p').length||cardProse(line)))after=' '+line;
    }
    return {key:link.key,...excerpt(before,after),anchor:label,fragment:link.fragment,...(card?{card:true}:{})};
  }

  function positions(rendered:string,targets:Set<string>){
    const shown=cheerio.load(rendered,null,false);
    const byHref=new Map<string,number[]>(),result:Record<string,number>={};
    // Optional thumbnail links can disappear during asset rewriting. Keep titles separate.
    const destination=(href:string,caption:boolean)=>JSON.stringify([href,caption]);
    shown('a[href]').each((index,node)=>{
      if(shown(node).closest(excluded).length)return;
      const href=destination(node.attribs.href!.trim(),shown(node).is('figure p a')),indices=byHref.get(href)??[];
      indices.push(index);byHref.set(href,indices);
    });
    const groups=new Map<string,Occurrence[]>();
    for(const link of links){
      if(!link.keys.some(key=>targets.has(key)))continue;
      const key=destination(link.href,$(link.node).is('figure p a'));
      const group=groups.get(key)??[];
      group.push(link);groups.set(key,group);
    }
    // Translation preserves link destinations. If an edit dropped a duplicate, never guess which one.
    for(const [href,group] of groups){
      const indices=byHref.get(href);
      if(indices?.length===group.length)group.forEach((link,i)=>{result[link.key]=indices[i]!;});
    }
    return result;
  }

  function mention(titles:string[]){
    if(!titles.length)return;
    const blocks=$(parallelBlocks).toArray();
    for(const node of blocks){
      const block=$(node);
      if(block.closest(excluded+',a').length||block.find(parallelBlocks).length)continue;
      const copy=block.clone();
      copy.find(excluded+',a,br').replaceWith('\n');
      for(const part of copy.text().split('\n')){
        const line=collapseWhitespace(part);
        for(const title of titles){
          const at=line.indexOf(title);
          if(at<0)continue;
          const before=line.slice(0,at),after=line.slice(at+title.length);
          if(/[\p{Script=Latin}\d_]$/u.test(before)&&/^[\p{Script=Latin}\d_]/u.test(title)
            ||/[\p{Script=Latin}\d_]$/u.test(title)&&/^[\p{Script=Latin}\d_]/u.test(after))continue;
          return {title,...excerpt(before,after)};
        }
      }
    }
  }
  function proseKeys(){
    const prose=new Set<string>();
    const paragraphs=new Map<AnyNode,boolean>();
    for(const link of occurrences){
      const block=$(link.node).closest(paragraph).first();
      if(!block.length||block.closest('figure,[data-reader-card]').length)continue;
      const node=block[0]!;
      if(!paragraphs.has(node)){
        const copy=block.clone();
        copy.find('a,pre,code,script,style,[hidden],[aria-hidden="true"]').remove();
        const words=collapseWhitespace(copy.text());
        paragraphs.set(node,(words.match(/[\p{L}\p{N}]/gu)?.length??0)>=32||(words.match(/\p{Script=Han}/gu)?.length??0)>=12);
      }
      if(paragraphs.get(node))for(const key of link.keys)prose.add(key);
    }
    return prose;
  }
  return {links:occurrences,keys:[...new Set(occurrences.flatMap(link=>link.keys))],context,positions,mention,proseKeys,
    targetsAt:(key:string)=>links.find(link=>link.key===key)?.keys};
}

function excerpt(before:string,after:string){
  const left=before.replace(/\s+/g,' ').trimStart(),right=after.replace(/\s+/g,' ').trimEnd();
  return {before:left.length>480?'…'+left.slice(-480):left,after:right.length>480?right.slice(0,480)+'…':right};
}

export function linkIndex(html:string,base:string,revision:string,bodyRevision:number|null){
  const parsed=articleLinks(html,base,bodyRevision);
  return {revision,bodyRevision,targets:parsed.keys.map(key=>sha256(key)),prose:[...parsed.proseKeys()].map(key=>sha256(key))};
}
