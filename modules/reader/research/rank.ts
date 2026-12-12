import {dimensions,encode,EncoderFailure} from './local.ts';

const stop=new Set(('怎么 如何 哪些 什么 为什么 哪里 怎样 有没有 一个 文章 作者 之前 记得 提到 关于 使用 是不是 可以 这个 时候 问题 解决 进行 什么样 是否 需要 以及 能够 '+
  'the for about when how what why was would should with that this can and does have are from which who where '+
  'to in of is on by at as if it an be do did we my your you or has will could were').split(' '));
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const aliases=[
  ['agent','agents','智能体'],['context rot','上下文污染','上下文腐化','上下文退化'],['context','上下文'],['handoff','hand off','交接'],
  ['checkpoint','checkpoints','检查点'],['memory','记忆'],['token','tokens','词元'],['harness','运行框架'],
  ['embedding','embeddings','嵌入向量'],['inference','reasoning','推理'],['retrieval','检索'],['evaluation','evals','评测'],
  ['verification','verify','验证'],['resume','恢复'],['training','训练'],['latency','延迟'],['模型','model','models'],
  ['cache','缓存'],['prompt','提示词'],['pricing','price','价格','费用'],
];

export function searchTerms(question:string){
  let rest=question.toLowerCase();
  const groups:string[][]=[];
  for(const list of aliases){
    const pattern=new RegExp(list.map(term=>/[a-z]/.test(term)?'\\b'+term+'\\b':term).join('|'),'g');
    if(!pattern.test(rest))continue;
    groups.push(list);
    rest=rest.replace(pattern,' ');
  }
  const tokens=new Set([...segmenter.segment(rest)].filter(word=>word.isWordLike&&word.segment.length>=2&&!stop.has(word.segment)).map(word=>word.segment));
  return [...groups,...[...tokens].map(token=>[token])].slice(0,32);
}

// E5 cosine scores include a large language-dependent baseline. Compare against
// neutral questions in the same language so unrelated Chinese prose doesn't drown out English evidence.
const controls=[
  ['这篇文章说了什么？','作者认为应该怎样做？','介绍一些技术方法。','这个问题如何解决？','给我一些建议。'],
  ['What is the article about?','How does this work?','What does the author recommend?','How can the problem be solved?'],
];
export type Query={phrase:string;terms:string[][];projection?:Float64Array};

function unitVector(bytes:Buffer,part:number){
  const vector=Float64Array.from(new Int8Array(bytes.buffer,bytes.byteOffset+part*dimensions,dimensions));
  const size=Math.hypot(...vector);
  if(!size)throw new EncoderFailure('本地语义模型没有返回有效向量。');
  return vector.map(x=>x/size);
}

export async function queries(questions:string[],semantic:boolean,signal?:AbortSignal):Promise<Query[]>{
  const items=questions.map(phrase=>({phrase:phrase.toLowerCase(),terms:searchTerms(phrase)}));
  if(!semantic||!questions.length)return items;
  const vectors=await encode([...questions,...controls.flat()],'query',signal);
  let n=questions.length;
  const references=controls.map(list=>list.map(()=>unitVector(vectors,n++)));
  return items.map((item,i)=>{
    const baseline=references[/\p{Script=Han}/u.test(item.phrase)?0:1]!;
    // Subtract the complete control centroid. The dot product measures the excess similarity
    // to this question, so passages with a high background score get no fixed advantage.
    const projection=unitVector(vectors,i).map((x,j)=>x-baseline.reduce((sum,b)=>sum+b[j]!,0)/baseline.length);
    return {...item,projection};
  });
}

function contains(text:string,term:string){
  let start=text.indexOf(term);
  if(start<0)return false;
  if(!/[a-z0-9]/.test(term))return true;
  while(start!==-1){
    const before=text[start-1]??'',after=text[start+term.length]??'';
    if(!(/[a-z0-9]/.test(term[0]!)&&/[a-z0-9]/.test(before))
      &&!(/[a-z0-9]/.test(term.at(-1)!)&&/[a-z0-9]/.test(after)))return true;
    start=text.indexOf(term,start+1);
  }
  return false;
}

export function relevance(query:Query,text:string,vectors:Buffer|null,part:number,tracking=false){
  const lower=text.toLowerCase();
  const exact=contains(lower,query.phrase);
  const matches=query.terms.filter(group=>group.some(term=>contains(lower,term))).length;
  const coverage=matches/Math.max(query.terms.length,1);
  let semantic=0;
  if(vectors&&query.projection){
    const offset=part*dimensions;
    let dot=0,size=0;
    for(let i=0;i<dimensions;i++){
      const value=vectors.readInt8(offset+i);
      dot+=value*query.projection[i]!;
      size+=value*value;
    }
    if(size)semantic=dot/Math.sqrt(size);
  }
  // The inbox should be quieter than a manual search. Don't notify on weak incidental matches.
  if(tracking&&!exact&&coverage<.65&&semantic<(matches ? .04 : .065))return 0;
  // English questions give smaller margins against Chinese evidence in research.local.ts.
  const minimum=/\p{Script=Han}/u.test(query.phrase) ? .04 : .03;
  if(!exact&&semantic<minimum&&coverage<.34&&matches<2)return 0;
  return (exact?3:0)+coverage+Math.max(0,semantic)*25;
}
