import {quantities} from '../quantities.ts';
import {suspectTerm} from './terminology.ts';

type Kind='term'|'scale'|'comparison'|'negation'|'condition'|'cause'|'omission'|'subject';
export type Finding={
  kind:Kind;level:'retry'|'review';source:string;translation:string;reason:string;
};

// 只在金额或明确的计数单位前展开英文缩写，避免把 CPU 型号、温度、字节等误作数量级。
function amounts(text:string){
  const scale:Record<string,string>={K:'thousand',M:'million',B:'billion'};
  const expand=(_:string,n:string,unit:string)=>n+' '+scale[unit]+' ';
  return quantities(text
    .replace(/((?:[$€£]|\bUSD)\s*\d[\d,.]{0,24})\s?([KMB])\b/g,expand)
    .replace(/\b(\d[\d,.]{0,24})\s?([KMB])(?=\s*(?:(?:input |output )?(?:tokens?|parameters?|models?|records?|users?|requests?|examples?|USD)\b|个|条|美元|参数|模型|词元|用户|请求|记录|示例|样本|输入|输出))/g,expand));
}

function mismatch(before:string,after:string,a:ReturnType<typeof amounts>,b:ReturnType<typeof amounts>){
  const {figures:original,rates}=a;
  const {figures:translated,rates:translatedRates}=b;
  const fail=(kind:Kind,reason:string)=>({kind,reason});
  if(rates.length&&translatedRates.length&&rates.join(',')!==translatedRates.join(','))
    return fail('scale','请保留原文每单位 token 的计费基数，核对每千和每百万的区别。');
  if((rates.length||/\b(?:input|output|prompt|completion|reasoning|sonnet|llm) tokens?\b|\bin token costs?\b/i.test(before))
    &&!/\b(?:access|auth|authentication|bearer|session|security|crypto|blockchain|jwt|oauth)\b/i.test(before)
    &&/(?:令牌|代币)/.test(after)&&!/(?:令牌|代币)/.test(before))
    return fail('term','这里的 token 是模型处理的文本单位。请保留英文 token，不要译为令牌或代币。');
  const missing=original.some(item=>!translated.some(t=>t.n===item.n));
  const added=translated.some(item=>!original.some(t=>t.n===item.n));
  if(missing&&added)return fail('scale','译文中的数字与原文不一致，请逐项核对数值、单位与数量级。');
  for(const unit of ['money','percent'] as const){
    const a=original.filter(n=>n[unit]),b=translated.filter(n=>n[unit]);
    if(a.some(item=>!b.some(t=>t.n===item.n&&t[unit]===item[unit]))||b.some(item=>!a.some(t=>t.n===item.n&&t[unit]===item[unit])))
      return fail('scale','价格或百分比与原文不符，请核对数值和单位，并区分百分比与百分点。');
  }
  if(/\b(?:open|closed)[ -]weights?\b/i.test(before)&&!/\b(?:open|closed)[ -]source\b/i.test(before)
    &&/(?:开源|闭源)/.test(after)&&!/(?:开源|闭源)/.test(before))
    return fail('term','原文描述权重的开放状态，请勿据此推断源码是否开放。');
  if(/\btab completion\b/i.test(before)&&!/\b(?:browser|URL)\b/i.test(before)
    &&/标签页(?:自动)?补全/.test(after))
    return fail('term','请核对代码补全的含义，不要译成浏览器标签页。');
}

export function factualIssue(before:string,after:string){
  return mismatch(before,after,amounts(before),amounts(after))?.reason;
}

const actors=new Map(Object.entries({
  client:'客户端',server:'服务器',model:'模型',user:'用户',agent:'智能体',tool:'工具',service:'服务',
  congestion:'拥塞',timeout:'超时',latency:'延迟',overload:'过载',error:'错误',request:'请求',
}));
const role=(name:string)=>actors.get(name.toLowerCase().replace(/s$/,''))??name;

// 片段和证据均取自被核对的文字。启发式线索不参与拒收，也不单独触发请求。
export function inspectTranslation(source:string,translation:string,nearby=''):Finding[]{
  const findings:Finding[]=[];
  const add=(kind:Kind,reason:string,from=source,to=translation,level:Finding['level']='review')=>{
    findings.push({kind,level,source:Array.from(from).slice(0,96).join(''),translation:Array.from(to).slice(0,96).join(''),reason});
  };
  const a=amounts(source),b=amounts(translation);
  const issue=mismatch(source,translation,a,b);
  if(issue)add(issue.kind,issue.reason,source,translation,'retry');
  const term=suspectTerm(source,translation,nearby);
  if(term&&issue?.kind!=='term')add('term',term.reason,term.source,term.translation);
  const negative=source.match(/\b(?:not(?! only\b)|never|cannot|without|no longer)\b|n['’]t\b/i);
  if(negative&&!/不|未|没|无|非|别|切忌|避免|禁止|拒绝|缺少|无法|忽略|跳过|省略|而非|无需/.test(translation))
    add('negation','核对否定词的作用对象，确认没有把否定译成肯定。',negative[0]);
  const skip=source.match(/^(?:skip|omit|exclude)\b/i);
  const reversed=translation.match(/(?:别|不可|不要|禁止|不得|不能)[^。，]{0,14}(?:跳过|省略|排除)/);
  if(skip&&reversed)add('negation','核对省略指令的方向，区分省略信息和不要省略。',skip[0],reversed[0]);

  const condition=source.match(/\b(?:only if|only when|unless|if|provided that|as long as)\b/i);
  if(condition&&(!/如果|若|只有|只要|仅|前提|除非|否则|一旦|当|情况下|时|才|则|是否|只在/.test(translation)
    ||/^only/i.test(condition[0])&&!/只有|仅|必须|才|只在|前提/.test(translation)))
    add('condition','核对前提、例外及必要条件是否保留。',condition[0]);

  const relation=source.match(/\b([a-zA-Z][\w-]*) (calls?|uses?|invokes?|blocks?|causes?|triggers?|outperforms?) (?:the |an? )?([a-zA-Z][\w-]*)\b/i);
  if(relation){
    const [,subject,verb,object]=relation;
    const left=role(subject!),right=role(object!);
    const reverse=translation.indexOf(right),end=translation.indexOf(left);
    if(reverse>=0&&end>reverse&&!/由|被|让|使得|来自|因为|受/.test(translation.slice(reverse,end))){
      const cause=/^(?:cause|trigger)/i.test(verb!);
      add(cause?'cause':'subject',cause?'核对原因和结果是否互换。':'核对动作发起者与作用对象，注意中文被动句。',relation[0],translation.slice(reverse,end+left.length));
    }
  }
  const cause=source.match(/\b(?:because|therefore|due to|as a result|causes?|leads? to)\b/i);
  if(cause&&!findings.some(f=>f.kind==='cause')&&!/因|由|所以|因此|从而|故|导致|使|致|造成|引起|触发|带来|结果/.test(translation))
    add('cause','核对因果关系是否被省略或改为先后关系。',cause[0]);

  if(/\b(?:times the|times as|[0-9]+x the)\b/i.test(source)&&/(?:提高|增长|增加|提升)了?[\d一二三四五六七八九十.]+倍/.test(translation.replace(/\s/g,'')))
    add('comparison','核对倍数描述的是结果还是增量，例如原来的三倍与增加三倍不同。');
  if((/\b(?:fewer|less|lower) than\b/i.test(source)&&/高于|多于|超过/.test(translation)
    ||/\b(?:higher|more|greater) than\b/i.test(source)&&/低于|少于|不足/.test(translation))&&!/不|未/.test(translation))
    add('comparison','确认比较方向、比较对象和基准一致。');
  if(/\b(?:worth|value)\b.{1,96}\bfor\b.{1,96}\btokens?\b/i.test(source)&&/换取|换来|换得/.test(translation))
    add('subject','分别核对交付价值和 token 开销，确认投入与产出的方向。');

  const missingRate=a.rates.length>b.rates.length;
  const missingNumber=a.figures.length>b.figures.length&&!/[零〇一二三四五六七八九十百千万亿]/.test(translation);
  const sentences=source.match(/[.!?](?:\s|$)/g)?.length??0;
  if(missingRate||missingNumber||sentences>1&&source.length>translation.length*5)
    add('omission',missingRate?'核对计费分母是否遗漏。':missingNumber?'核对原文中的数量是否全部保留。':'译文明显较短，请逐句核对是否漏译。');
  return findings;
}
