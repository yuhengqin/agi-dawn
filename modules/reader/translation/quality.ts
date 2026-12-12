import * as cheerio from 'cheerio';
import type {Element} from 'domhandler';
import {articleTerms,termAdvice,tokenPhrases} from './terminology.ts';
import type {Finding} from './facts.ts';
export {factualIssue} from './facts.ts';

// 顺序和内容参与还原第一版上下文的回执身份。新增义项统一放在 terminology.ts。
const terms=[
  ['agent harness','智能体运行框架'],['context window','上下文窗口'],['context engineering','上下文工程'],
  ['context rot','上下文退化'],['prompt caching','提示词缓存'],['prompt injection','提示词注入'],
  ['open weights','开放权重'],['closed weights','权重不公开'],['training-serving skew','训练-服务偏差'],
  ['tab completion','代码补全'],['fuzz cache','模糊测试缓存'],['page fault','缺页异常'],
  ['feature allow list','特征允许列表'],['reasoning effort','推理强度'],['task runner','任务运行器'],
  ['fine-tuning','微调'],['retrieval-augmented generation','检索增强生成'],
] as const;
export interface PreviousContext {
  outline:string[];opening:string;terms:Record<string,string>;before?:string;after?:string;
}
type Section={from:number;through:number;path:string[];lead:string;senses:ReturnType<typeof termAdvice>};
export interface TranslationContext extends PreviousContext {
  middle?:string;closing?:string;articleTerms:string[];sections:Section[];
  checks?:Array<Finding&{segment:number}>;
  // 只用于还原旧回执身份。JSON 序列化不会把方法发给模型。
  previous():PreviousContext;
  beforeCounts():TranslationContext;
}

const clip=(value:string,limit:number)=>Array.from(value).slice(0,limit).join('');

/** All context is a deterministic projection of this revision's shielded source, never a previous answer or a private note. */
export function articleContext(parts:{html:string;heading?:number}[]){
  const lines=parts.map(part=>cheerio.load(part.html,null,false).root().text().replace(/⟦\d+⟧/g,' ')
    .replace(/https?:\/\/[^\s<>]+/g,'').replace(/\s+/g,' ').trim());
  const outline=lines.filter((text,i)=>text&&parts[i]!.heading).slice(0,10).map(text=>clip(text,64));
  const opening=clip(lines.find((text,i)=>!parts[i]!.heading&&text)??'',180);
  const lower=lines.join(' ').toLowerCase();
  const oldTerms=Object.fromEntries(terms.filter(([en])=>lower.includes(en)));
  const v2Terms=Object.fromEntries(terms.filter(([en])=>en!=='page fault'&&en!=='tab completion'&&new RegExp('\\b'+en+'s?\\b').test(lower)));
  const glossary={...v2Terms,...tokenPhrases(lines)};
  const names=articleTerms(lines.join('\n'));
  const prose=lines.filter((line,i)=>line&&!parts[i]!.heading);
  const middle=prose.length>3?clip(prose[Math.floor(prose.length/2)]!,120):undefined;
  const closing=prose.length>1?Array.from(prose.at(-1)!).slice(-140).join(''):undefined;
  const headings:string[]=[];
  let section={path:[] as string[],lead:''};
  const sections=parts.map(({heading},i)=>{
    if(heading){
      headings.length=heading-1;
      headings.push(clip(lines[i]!,56));
      section={path:headings.filter(Boolean).slice(-3),lead:''};
    }else if(!section.lead)section.lead=clip(lines[i]!,120);
    return section;
  });
  function nearby(index:number){
    const {path,lead}=sections[index]!;
    return [...path,lead].join(' ');
  }
  function batch(indices:number[]):TranslationContext{
    const first=indices[0]!,last=indices.at(-1)!;
    const before=first>0?Array.from(lines.slice(Math.max(0,first-2),first).join(' ')).slice(-160).join(''):undefined;
    const after=last+1<parts.length?clip(lines.slice(last+1,last+3).join(' '),160):undefined;
    // 重试、复核和正文维修都可能跳过中间片段。按实际请求序号标注章节。
    const groups:Section[]=[];
    let remainingSenses=10;
    for(let start=0;start<indices.length&&groups.length<6;){
      const current=sections[indices[start]!]!;
      let end=start+1;
      while(end<indices.length&&sections[indices[end]!]===current)end++;
      const text=indices.slice(start,end).map(i=>lines[i]).join('\n');
      const senses=termAdvice(text,nearby(indices[start]!),remainingSenses);
      remainingSenses-=senses.length;
      groups.push({from:start+1,through:end,...current,senses});
      start=end;
    }
    return {
      opening,outline,terms:glossary,before,after,middle,closing,articleTerms:names,sections:groups,
      previous:()=>({opening,outline,terms:oldTerms,before,after}),
      beforeCounts(){return {...this,terms:v2Terms};},
    };
  }
  return {batch,nearby};
}

// Siblings may move with Chinese word order. Neither the hierarchy nor any attributes can be invented by the translator.
export function inlineStructure($:cheerio.CheerioAPI){
  const describe=(node:Element):string=>JSON.stringify([node.name,Object.entries(node.attribs).sort(([a],[b])=>a.localeCompare(b))])
    +'('+$(node).children().toArray().map(describe).sort().join(',')+')';
  return $.root().children().toArray().map(describe).sort().join('\n');
}
