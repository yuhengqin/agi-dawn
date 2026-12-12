import {diff,isDeepStrictEqual} from 'node:util';
import * as cheerio from 'cheerio';
import type {ArchiveSnapshot,ChangedParagraph,ComparedSnapshot,SnapshotComparison} from '../contracts.ts';
import {bodyFragments,type Fragment} from '../research/passages.ts';

function inspect(snapshot:ArchiveSnapshot,missingImages:number){
  const {id,title,bodyRevision,createdAt,status,author,originalUrl,publishedAt,sourceName,quality,issues}=snapshot;
  const $=cheerio.load(snapshot.bodyHtml,null,false);
  const parts=bodyFragments($);
  const links=$('a[href]').toArray().map(node=>node.attribs.href);
  const images=$('img[src]').toArray().map(node=>node.attribs.src);
  let characters=0;
  for(const part of parts)for(const _ of part.text)characters++;
  const summary:ComparedSnapshot={
    id,title,bodyRevision,createdAt,status,author,originalUrl,publishedAt,sourceName,quality,
    characters,
    codeBlocks:$('pre').length,images:new Set(images).size,missingImages,links:links.length,issues:issues.length,
  };
  return {parts,summary,links,images};
}

// Keep a changed number or a single edited line visible even when it is deep in a large code block.
function excerpt(part:Fragment,other:Fragment|undefined):ChangedParagraph{
  const value=part.text,peer=other?.text??'';
  let first=0,end=value.length,last=peer.length;
  while(first<end&&value[first]===peer[first])first++;
  while(end>first&&last>first&&value[end-1]===peer[last-1]){end--;last--;}
  const safe=(i:number)=>i>0&&/[\uDC00-\uDFFF]/.test(value[i]??'')?i-1:i;
  first=safe(first);
  if(safe(end)!==end)end++;
  const offset=Math.max(0,Math.min(value.length-720,first-160));
  const start=safe(offset)===offset?offset:offset+1;
  const stop=safe(Math.min(value.length,start+720));
  const prefix=start?'…':'';
  const text=prefix+value.slice(start,stop)+(stop<value.length?'…':'');
  return {block:part.block,text,highlight:[prefix.length+first-start,prefix.length+Math.min(stop,end)-start]};
}

// Find stable paragraph boundaries before running the edit algorithm. This caps its quadratic
// worst case on wholesale rewrites and keeps original block numbers for unchanged duplicates.
function changedRanges(old:Fragment[],current:Fragment[]){
  const changes:SnapshotComparison['changes']=[];
  let added=0,removed=0,skipped=false,truncated=false,remaining=80;
  const append=(left:Fragment[],right:Fragment[])=>{
    removed+=left.length;added+=right.length;
    if(!remaining){truncated=true;return;}
    const take=(parts:Fragment[],peer:Fragment[])=>{
      if(parts.length>remaining)truncated=true;
      return parts.slice(0,remaining).map(part=>{
        const line=excerpt(part,parts.length===1&&peer.length===1?peer[0]:undefined);
        if(line.text!==part.text)truncated=true;
        return line;
      });
    };
    changes.push({before:take(left,right),after:take(right,left)});
    remaining=Math.max(0,remaining-Math.max(left.length,right.length));
  };
  const align=(left:Fragment[],right:Fragment[],depth:number)=>{
    let start=0,a=left.length,b=right.length;
    while(start<a&&start<b&&left[start]!.text===right[start]!.text)start++;
    while(a>start&&b>start&&left[a-1]!.text===right[b-1]!.text){a--;b--;}
    if(start===a&&start===b)return;
    if(start===a||start===b){append(left.slice(start,a),right.slice(start,b));return;}
    if(a+b-start*2>1200){
      const positions=new Map<string,number>();
      for(let j=start;j<b;j++){
        const text=right[j]!.text;
        positions.set(text,positions.has(text)?-1:j);
      }
      const middle=Math.floor((a+start)/2);
      let pivot=-1,match=-1,shared=false;
      for(let i=start;i<a;i++){
        const j=positions.get(left[i]!.text);
        if(j===undefined)continue;
        shared=true;
        if(j>=0&&Math.abs(i-middle)<Math.abs(pivot-middle)){pivot=i;match=j;}
      }
      if(!shared){append(left.slice(start,a),right.slice(start,b));return;}
      if(pivot<0||depth>=10){skipped=true;return;}
      align(left.slice(start,pivot),right.slice(start,match),depth+1);
      align(left.slice(pivot+1,a),right.slice(match+1,b),depth+1);
      return;
    }
    let i=start,j=start,from=i,to=j;
    const flush=()=>{if(i!==from||j!==to)append(left.slice(from,i),right.slice(to,j));};
    const text=(part:Fragment)=>part.text;
    for(const [operation] of diff(right.slice(start,b).map(text),left.slice(start,a).map(text))){
      if(operation===-1)i++;
      else if(operation===1)j++;
      else{flush();from=++i;to=++j;}
    }
    flush();
  };
  align(old,current,0);
  return {changes,added,removed,skipped,truncated};
}

export function compareSnapshots(before:ArchiveSnapshot,after:ArchiveSnapshot,beforeMissing:number,afterMissing:number,assetsChanged:boolean):SnapshotComparison{
  const a=inspect(before,beforeMissing),b=inspect(after,afterMissing);
  return {
    before:a.summary,after:b.summary,
    htmlChanged:before.bodyHtml!==after.bodyHtml,
    linksChanged:!isDeepStrictEqual(a.links,b.links),
    imagesChanged:assetsChanged||!isDeepStrictEqual(a.images,b.images),
    issuesChanged:!isDeepStrictEqual(before.issues,after.issues),
    ...changedRanges(a.parts,b.parts),
  };
}
