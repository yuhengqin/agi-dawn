import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {REPO_ROOT} from '@agidawn/backend/config';
import {shutdownSignal} from '@agidawn/backend/lib/shutdown';

export const dimensions=384;
export const modelDir=()=>process.env.READER_MODEL_DIR||path.join(REPO_ROOT,'.data/research-model');
function installed(files:string[]){
  if(process.env.NODE_ENV==='test'&&!process.env.READER_MODEL_DIR)return false;
  return ['runtime/bin/python',...files].every(name=>existsSync(path.join(modelDir(),name)));
}
export const localModelAvailable=()=>installed(['tokenizer.json','model_qint8_avx512_vnni.onnx']);
export const answerModelAvailable=()=>installed(['Qwen3-1.7B-Q8_0.gguf']);

export class EncoderFailure extends Error {}
export class LocalInferenceError extends Error {}
function invoke(script:'encode.py'|'answer.py',input:unknown,maxBuffer:number,signal?:AbortSignal){
  const root=modelDir();
  return new Promise<Buffer>((resolve,reject)=>{
    const fail=()=>reject(script==='encode.py'?new EncoderFailure('本地语义模型不可用，请检查模型文件和运行环境。'):
      new LocalInferenceError('本机未能生成回答。请减少材料或检查模型后重试。'));
    const child=execFile(path.join(root,'runtime/bin/python'),['-I',path.join(import.meta.dirname,script),root],{
      env:{LANG:'C.UTF-8',TOKENIZERS_PARALLELISM:'false',OPENBLAS_NUM_THREADS:'1'},
      timeout:120_000,signal:signal?AbortSignal.any([shutdownSignal.signal,signal]):shutdownSignal.signal,
      encoding:'buffer',maxBuffer:Math.max(65536,maxBuffer),
    },(error,stdout)=>{
      if(error)return fail();
      resolve(stdout);
    });
    child.stdin!.on('error',fail);
    child.stdin!.end(JSON.stringify(input));
  });
}

export async function encode(lines:string[],kind:'passage'|'query',signal?:AbortSignal){
  if(!lines.length)return Buffer.alloc(0);
  const output=await invoke('encode.py',lines.map(line=>kind+': '+line),lines.length*dimensions,signal);
  if(output.length!==lines.length*dimensions)throw new EncoderFailure('本地模型返回的向量长度与索引不符。');
  return output;
}

let generating=false;
export async function generateAnswer(input:unknown,signal?:AbortSignal):Promise<unknown>{
  if(!answerModelAvailable())throw new LocalInferenceError('本机尚未安装回答模型，仍可查阅材料。');
  if(generating)throw new LocalInferenceError('本机正在生成另一条回答，请稍后再试。');
  generating=true;
  try{
    const output=await invoke('answer.py',input,65536,signal);
    try{return JSON.parse(output.toString('utf8'));}
    catch{throw new LocalInferenceError('本次回答不完整，请重新选择材料后重试。');}
  }finally{generating=false;}
}
