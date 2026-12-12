// Offline only. Never open evidence links or echo input on validation errors.
import {readFileSync} from 'node:fs';
import {z} from 'zod';

const number=z.int().positive().max(200);
const link=z.string().max(2048).refine(value=>{
  if(!URL.canParse(value))return false;
  const url=new URL(value);
  return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password&&!url.search
    &&/^\/admin\/reader\/(snapshots|articles)\/[\w-]+$/.test(url.pathname)
    &&(!url.hash||/^#(?:research-block-\d+|excerpt:(?:translation|article):[\w-]+:[a-f0-9]{32}:\d+)$/.test(url.hash));
});
const file=z.object({
  format:z.literal('agidawn-research-v1'),question:z.string().trim().min(2).max(300),
  materials:z.array(z.object({
    number,group:z.enum(['incoming','seen','pinned']),field:z.enum(['article','archive','translation']),
    source:z.string(),title:z.string(),author:z.string().nullable(),
    publishedAt:z.iso.datetime().nullable(),discoveredAt:z.iso.datetime(),
    quote:z.string().min(1).max(520),url:link,sameAs:number.nullable(),
  }).strict()).min(1).max(200),
}).strict();
const citations=z.array(z.object({number,quote:z.string().min(1).max(520)}).strict()).min(1);

export function verify(input:unknown,references?:unknown){
  const packet=file.safeParse(input);
  if(!packet.success)throw new Error('材料格式有误，请从专题的“对照线索”重新下载。');
  const {materials}=packet.data;
  const byNumber=new Map(materials.map(m=>[m.number,m]));
  if(byNumber.size!==materials.length||materials.some(m=>!m.quote.trim()||m.sameAs!==null&&
    (m.sameAs>=m.number||byNumber.get(m.sameAs)?.quote!==m.quote)))throw new Error('材料编号或重复摘录不一致。');
  const checks=references===undefined?[]:citations.parse(references);
  for(const check of checks){
    if(!check.quote.trim()||!byNumber.get(check.number)?.quote.includes(check.quote))
      throw new Error('材料 ['+check.number+'] 中找不到该引文。');
  }
  return {materials:materials.length,incoming:materials.filter(m=>m.group==='incoming').length,
    distinctQuotes:new Set(materials.map(m=>m.quote)).size,verified:checks.length};
}

if(import.meta.main){
  const [path,flag,...rest]=process.argv.slice(2);
  try{
    if(!path||rest.length||flag!==undefined&&flag!=='--citations')throw new Error('用法 verify.ts FILE [--citations]');
    const packet=JSON.parse(readFileSync(path,'utf8'));
    console.log(JSON.stringify(verify(packet,flag?JSON.parse(readFileSync(0,'utf8')):undefined)));
  }catch(error){
    console.error(error instanceof Error&&/^(?:材料|用法)/.test(error.message)?error.message:'文件读取失败或引文格式有误，请检查输入。');
    process.exitCode=1;
  }
}
