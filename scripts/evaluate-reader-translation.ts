import {readFileSync} from 'node:fs';
import history from '../modules/reader/tests/fixtures/translation-regressions.json' with {type:'json'};
import contrasts from '../modules/reader/tests/fixtures/translation-contrast.json' with {type:'json'};
import {inspectTranslation} from '../modules/reader/translation/facts.ts';

const cases=[...history,...contrasts];
const ids=new Set(cases.map(item=>item.id));
if(ids.size!==cases.length)throw new Error('翻译样本 ID 重复');

function candidates(path:string){
  const translations=new Map<string,string>();
  const lines=readFileSync(path==='-'?0:path,'utf8').split(/\r?\n/);
  for(const [line,text] of lines.entries()){
    if(!text.trim())continue;
    let value;
    try{value=JSON.parse(text);}
    catch{throw new Error('第 '+(line+1)+' 行不是有效 JSON');}
    if(!ids.has(value?.id)||typeof value.translation!=='string'||!value.translation.trim())
      throw new Error('第 '+(line+1)+' 行需要样本 ID 和非空 translation');
    if(translations.has(value.id))throw new Error('重复的样本 ID '+value.id);
    translations.set(value.id,value.translation.trim());
  }
  const missing=[...ids].filter(id=>!translations.has(id));
  if(missing.length)throw new Error('缺少样本 '+missing.join(', '));
  return translations;
}

function evaluate(current?:Map<string,string>,baseline?:Map<string,string>){
  const results=cases.map(sample=>{
    const {id,source,context,criterion,reference,observed,kind}=sample;
    const translation=current?.get(id)??observed;
    const findings=inspectTranslation(source,translation,context);
    const previous=baseline?.get(id)??observed;
    const prior=inspectTranslation(source,previous,context);
    const referenceFindings=inspectTranslation(source,reference,context);
    const added=findings.filter(f=>!prior.some(p=>p.kind===f.kind)).map(f=>f.kind);
    const cleared=prior.filter(p=>!findings.some(f=>p.kind===f.kind)).map(p=>p.kind);
    return {id,group:'origin' in sample?'history':'contrast',kind,source,context,criterion,reference,
      referenceFindings,previous,prior,translation,findings,added,cleared};
  });
  const summary={
    total:results.length,history:history.length,contrast:contrasts.length,
    flagged:results.filter(r=>r.findings.length).length,
    retry:results.filter(r=>r.findings.some(f=>f.level==='retry')).length,
    referenceFlags:results.filter(r=>r.referenceFindings.length).map(r=>r.id),
    added:results.filter(r=>r.added.length).map(r=>r.id),
    cleared:results.filter(r=>r.cleared.length).map(r=>r.id),
    ...(!current?{missed:results.filter(r=>!r.findings.some(f=>f.kind===r.kind)).map(r=>r.id)}:{}),
  };
  return {summary,results};
}

export function runEvaluation(args:string[]){
  if(args.length===1&&args[0]==='--inputs')
    return cases.map(({id,context,source})=>JSON.stringify({id,context,source})).join('\n');
  if(args.length&&!(args[0]==='--candidates'&&(args.length===2||args.length===4&&args[2]==='--baseline')))
    throw new Error('用法 node scripts/evaluate-reader-translation.ts [--inputs | --candidates FILE [--baseline FILE]]');
  if(args[1]==='-'&&args[3]==='-')throw new Error('标准输入只能使用一次');
  const report=evaluate(args.length?candidates(args[1]!):undefined,args.length===4?candidates(args[3]!):undefined);
  return JSON.stringify(report,null,2);
}

if(import.meta.main)console.log(runEvaluation(process.argv.slice(2)));
