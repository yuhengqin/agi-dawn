import * as cheerio from 'cheerio';
import type {Element} from 'domhandler';
import {quantities} from '../quantities.ts';

const terms=[
  ['agent harness','智能体运行框架'],['context window','上下文窗口'],['context engineering','上下文工程'],
  ['context rot','上下文退化'],['prompt caching','提示词缓存'],['prompt injection','提示词注入'],
  ['open weights','开放权重'],['closed weights','权重不公开'],['training-serving skew','训练-服务偏差'],
  ['tab completion','代码补全'],['fuzz cache','模糊测试缓存'],['page fault','缺页异常'],
  ['feature allow list','特征允许列表'],['reasoning effort','推理强度'],['task runner','任务运行器'],
  ['fine-tuning','微调'],['retrieval-augmented generation','检索增强生成'],
] as const;
export interface TranslationContext {
  outline:string[];opening:string;terms:Record<string,string>;before?:string;after?:string;
}

const clip=(value:string,limit:number)=>Array.from(value).slice(0,limit).join('');

/** All context is a deterministic projection of this revision's shielded source, never a previous answer or a private note. */
export function articleContext(parts:{html:string;heading:boolean}[]){
  const lines=parts.map(part=>cheerio.load(part.html,null,false).root().text().replace(/⟦\d+⟧/g,' ')
    .replace(/https?:\/\/[^\s<>]+/g,'').replace(/\s+/g,' ').trim());
  const outline=lines.filter((text,i)=>text&&parts[i]!.heading).slice(0,10).map(text=>clip(text,64));
  const opening=clip(lines.find((text,i)=>!parts[i]!.heading&&text)??'',180);
  const source=lines.join(' ').toLowerCase();
  const glossary=Object.fromEntries(terms.filter(([en])=>source.includes(en)));
  return (first:number,last:number):TranslationContext=>({
    opening,outline,terms:glossary,
    before:first>0?Array.from(lines.slice(Math.max(0,first-2),first).join(' ')).slice(-160).join(''):undefined,
    after:last+1<parts.length?clip(lines.slice(last+1,last+3).join(' '),160):undefined,
  });
}

// Siblings may move with Chinese word order. Neither the hierarchy nor any attributes can be invented by the translator.
export function inlineStructure($:cheerio.CheerioAPI){
  const describe=(node:Element):string=>JSON.stringify([node.name,Object.entries(node.attribs).sort(([a],[b])=>a.localeCompare(b))])
    +'('+$(node).children().toArray().map(describe).sort().join(',')+')';
  return $.root().children().toArray().map(describe).sort().join('\n');
}

export function factualIssue(before:string,after:string){
  const {figures:original,rates}=quantities(before);
  const {figures:translated,rates:translatedRates}=quantities(after);
  if(rates.length&&translatedRates.length&&rates.join(',')!==translatedRates.join(','))
    return '请保留原文每单位 token 的计费基数，核对每千和每百万的区别。';
  if((rates.length||/\b(?:input|output|prompt|completion|reasoning|sonnet|llm) tokens?\b|\bin token costs?\b/i.test(before))
    &&!/\b(?:access|auth|bearer|session|security|crypto|blockchain|jwt|oauth)\b/i.test(before)
    &&/(?:令牌|代币)/.test(after)&&!/(?:令牌|代币)/.test(before))
    return '这里的 token 是模型处理的文本单位。请保留英文 token，不要译为令牌或代币。';
  const missing=original.some(item=>!translated.some(t=>t.n===item.n));
  const added=translated.some(item=>!original.some(t=>t.n===item.n));
  if(missing&&added)return '译文中的数字与原文不一致，请逐项核对数值、单位与数量级。';
  for(const unit of ['money','percent'] as const){
    const a=original.filter(n=>n[unit]),b=translated.filter(n=>n[unit]);
    if(a.some(item=>!b.some(t=>t.n===item.n&&t[unit]===item[unit]))||b.some(item=>!a.some(t=>t.n===item.n&&t[unit]===item[unit])))
      return '价格或百分比与原文不符，请核对数值和单位，并区分百分比与百分点。';
  }
  if(/\b(?:open|closed)[ -]weights?\b/i.test(before)&&!/\b(?:open|closed)[ -]source\b/i.test(before)
    &&/(?:开源|闭源)/.test(after)&&!/(?:开源|闭源)/.test(before))
    return '原文描述权重的开放状态，请勿据此推断源码是否开放。';
  if(/\btab completion\b/i.test(before)&&/标签页(?:自动)?补全/.test(after))
    return '请核对代码补全的含义，不要译成浏览器标签页。';
}
