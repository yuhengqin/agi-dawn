import * as cheerio from 'cheerio';
import {parallelBlocks,type ParallelText} from '@agidawn/contracts/site';

function paragraphs(html:string){
  const $=cheerio.load(html,null,false);
  return $(parallelBlocks).toArray().map(node=>{
    const element=$(node);
    // Keep the ordinal of compound blocks, but never repeat all their descendants.
    const shape=element.parents().toArray().map(parent=>parent.name).reverse().concat(node.name).join('/');
    if(element.find(parallelBlocks).length||element.closest('pre,[hidden],[data-reader-outline-slot]').length)return {shape,text:''};
    const copy=element.clone();
    copy.find('br').replaceWith('\n');
    copy.find('script,style,svg,video,.katex-mathml').remove();
    return {shape,text:copy.text().replace(/\s+/g,' ').trim()};
  });
}

/** A legacy cleanup may have removed a paragraph in only one language. Don't guess its offset. */
export function parallelText(source:string,translated:string):ParallelText[]{
  const before=paragraphs(source),after=paragraphs(translated);
  if(before.length!==after.length||before.some((line,i)=>line.shape!==after[i]!.shape))return [];
  return before.flatMap(({text},block)=>text&&after[block]!.text&&text!==after[block]!.text?[{block,original:text}]:[]);
}
