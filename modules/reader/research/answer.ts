import {z} from 'zod';
import {sql} from '@agidawn/backend/db';
import {Conflict} from '@agidawn/backend/audit';
import type {ResearchAnswer,ResearchHit,ResearchRef} from '../contracts.ts';
import {researchQuantities,supportsTokenPrices} from '../quantities.ts';
import {refKey} from '../research-links.ts';
import {reference,resolveEvidence} from './documents.ts';
import {generateAnswer,LocalInferenceError} from './local.ts';
import {questionText} from './search.ts';

const request=z.object({question:questionText,refs:z.array(reference).min(1).max(4)
  .refine(refs=>new Set(refs.map(refKey)).size===refs.length,'请选择不同的材料。')}).strict();
const output=z.object({claims:z.array(z.object({
  source:z.int().min(1).max(4),quote:z.string().trim().min(1).max(520),answer:z.string().trim().min(1).max(400),
}).strict()).max(2)}).strict();

export function checkedAnswer(raw:unknown,passages:string[]):ResearchAnswer{
  const result=output.safeParse(raw);
  if(!result.success)throw new LocalInferenceError('本次回答格式不完整，请重试。');
  const claims:ResearchAnswer['claims']=[];
  for(const item of result.data.claims){
    const text=passages[item.source-1];
    // The digest of a source is not proof of a quote. Compare the exact, unmodified excerpt.
    if(!text||item.quote.length<Math.min(6,text.length)||!text.includes(item.quote))continue;
    if(claims.some(accepted=>accepted.source===item.source))continue;
    if(/https?:\/\/|<\||\[\d+\]/i.test(item.answer))continue;
    const quote=researchQuantities(item.quote),answer=researchQuantities(item.answer);
    if(answer.rates.some(rate=>!quote.rates.includes(rate)))continue;
    if(answer.figures.some(value=>!quote.figures.some(ref=>
      ref.n===value.n&&ref.percent===value.percent&&ref.money===value.money)))continue;
    if(quote.rates.length&&quote.figures.some(f=>f.money)&&!supportsTokenPrices(item.quote,item.answer))continue;
    claims.push(item);
  }
  return {claims};
}

async function readPassages(refs:ResearchRef[]){
  const rows=await resolveEvidence(sql,refs);
  if(!rows.every((row):row is ResearchHit=>row!==null))
    throw new Conflict('所选材料已更新或不可用，请重新检索核对。');
  return rows.map(row=>row.text);
}

export async function answerResearch(input:unknown,signal?:AbortSignal,generate=generateAnswer){
  const {question,refs}=request.parse(input);
  const texts=await readPassages(refs);
  const passages=texts.map((text,i)=>({source:i+1,text}));
  const raw=await generate({passages,question},signal);
  // Do not hold a transaction open during inference. A note or a translation can be withdrawn meanwhile.
  const current=await readPassages(refs);
  if(current.some((text,i)=>text!==texts[i]))throw new Conflict('所选材料发生变化，请重新检索核对。');
  return checkedAnswer(raw,texts);
}
