import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {REPO_ROOT} from '@agidawn/backend/config';
import {shutdownSignal} from '@agidawn/backend/lib/shutdown';

export const dimensions=384;
export const modelDir=()=>process.env.READER_MODEL_DIR||path.join(REPO_ROOT,'.data/research-model');
export function localModelAvailable(){
  if(process.env.NODE_ENV==='test'&&!process.env.READER_MODEL_DIR)return false;
  return ['runtime/bin/python','tokenizer.json','model_qint8_avx512_vnni.onnx'].every(name=>existsSync(path.join(modelDir(),name)));
}

export class EncoderFailure extends Error {}
export async function encode(lines:string[],kind:'passage'|'query'){
  if(!lines.length)return Buffer.alloc(0);
  const root=modelDir();
  return new Promise<Buffer>((resolve,reject)=>{
    const fail=()=>reject(new EncoderFailure('本地语义模型不可用，请检查模型文件和运行环境。'));
    const child=execFile(path.join(root,'runtime/bin/python'),['-I',path.join(import.meta.dirname,'encode.py'),root],{
      env:{LANG:'C.UTF-8',TOKENIZERS_PARALLELISM:'false',OPENBLAS_NUM_THREADS:'1'},
      timeout:120_000,signal:shutdownSignal.signal,encoding:'buffer',maxBuffer:Math.max(65536,lines.length*dimensions),
    },(error,stdout)=>{
      if(error||stdout.length!==lines.length*dimensions)return fail();
      resolve(stdout);
    });
    child.stdin!.on('error',fail);
    child.stdin!.end(JSON.stringify(lines.map(line=>kind+': '+line)));
  });
}
