import * as cheerio from 'cheerio';
import type {AnyNode} from 'domhandler';
import {researchBlockSelector} from '../contracts.ts';

export type Fragment={text:string;block:number|null};

/** Keep the same ordinal as the snapshot reader, including headings, tables and nested lists. */
export function bodyFragments(html:string|cheerio.CheerioAPI):Fragment[]{
  const $=typeof html==='string'?cheerio.load(html,null,false):html;
  const positions=new Map<AnyNode,number>($(researchBlockSelector).toArray().map((node,i)=>[node,i]));
  $('script,style,svg,video,.katex-mathml,[hidden]').remove();
  const output:Fragment[]=[];
  let text='';
  const flush=(block:number|null,code:boolean)=>{
    const value=code?text.trimEnd():text.replace(/\s+/gu,' ').trim();
    if(value.trim())output.push({text:value,block});
    text='';
  };
  const visit=(node:AnyNode,parent:number|null,code:boolean)=>{
    if(node.type==='text'){text+=node.data;return;}
    if(node.type!=='tag')return;
    const next=positions.get(node);
    if(next!==undefined||node.name==='hr')flush(parent,code);
    if(node.name==='br'||node.name==='td'||node.name==='th')text+=' ';
    if(node.name==='img'&&node.attribs.alt)text+=' '+node.attribs.alt+' ';
    for(const child of node.children)visit(child,next??parent,code||node.name==='pre');
    if(next!==undefined)flush(next,code||node.name==='pre');
  };
  for(const node of $.root().contents().toArray())visit(node,null,false);
  flush(null,false);
  return output;
}

/** Prefer a sentence boundary. Never split a UTF-16 surrogate pair in a long line of code. */
export function splitFragments(parts:Fragment[]):Fragment[]{
  return parts.flatMap(({text,block})=>{
    const output:Fragment[]=[];
    while(text.length>520){
      const boundary=Math.max(...['。','！','？','\n','. ',' '].map(end=>text.lastIndexOf(end,518)))+1;
      const cut=boundary>250?boundary:/[\uD800-\uDBFF]/.test(text[519]!)?519:520;
      output.push({text:text.slice(0,cut).trim(),block});
      text=text.slice(cut).trimStart();
    }
    if(text.trim())output.push({text:text.trim(),block});
    return output;
  });
}
