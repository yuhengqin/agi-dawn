// 人工维护的义项。cue 只匹配原文或所在章节的线索，avoid 仅提示复核，不能用于替换。
type Sense={when:string;cue:RegExp;prefer:string;avoid:string[]};
type Entry={term:string;match:RegExp;senses:Sense[]};
const entries:Entry[]=[
  {term:'harness',match:/\bharness(?:es)?\b/i,senses:[
    {when:'智能体调用模型或工具',cue:/\b(?:agents?|Claude|tool calls?|LLMs?)\b/i,prefer:'运行框架',avoid:['测试框架','安全带']},
    {when:'自动化测试',cue:/\b(?:tests?|testing|fixtures?|fuzzing)\b/i,prefer:'测试框架',avoid:['智能体运行框架']},
  ]},
  {term:'token',match:/\btokens?\b/i,senses:[
    {when:'模型输入输出、上下文与计费',cue:/\b(?:LLMs?|Sonnet|GPT|context window|(?:input|output|prompt|reasoning) tokens?|in token costs?)\b/i,prefer:'token',avoid:['令牌','代币']},
    {when:'身份认证',cue:/\b(?:access|auth|authentication|bearer|session|JWT|OAuth)\b/i,prefer:'令牌',avoid:['代币']},
    {when:'区块链',cue:/\b(?:crypto|blockchain|ethereum)\b/i,prefer:'代币',avoid:['访问令牌']},
  ]},
  {term:'feature',match:/\bfeatures?\b/i,senses:[
    {when:'机器学习输入',cue:/\b(?:training|embeddings?|machine learning|feature stores?|vectors?)\b/i,prefer:'特征',avoid:['功能']},
    {when:'产品能力',cue:/\b(?:UI|release|product|rollout|launch|users?)\b/i,prefer:'功能',avoid:['特征']},
  ]},
  {term:'watermark',match:/\bwatermarks?\b/i,senses:[
    {when:'流处理的事件时间',cue:/\b(?:streams?|streaming|event time|late events?|Flink)\b/i,prefer:'水位线',avoid:['水印']},
    {when:'图像或内容标记',cue:/\b(?:images?|photos?|videos?|copyright)\b/i,prefer:'水印',avoid:['水位线']},
  ]},
  {term:'impression',match:/\bimpressions?\b/i,senses:[
    {when:'广告或推荐计数',cue:/\b(?:ads?|clicks?|CTR|recommendations?)\b/i,prefer:'曝光',avoid:['印象']},
    {when:'个人观感',cue:/\b(?:first impression|my impression|under the impression)\b/i,prefer:'印象',avoid:['曝光量']},
  ]},
  {term:'agent',match:/\bagents?\b/i,senses:[
    {when:'AI 自主执行任务',cue:/\b(?:AI|LLMs?|coding|tool calls?|models?)\b/i,prefer:'智能体',avoid:['代理服务器']},
    {when:'HTTP 用户代理',cue:/\buser[ -]agent\b/i,prefer:'用户代理',avoid:['智能体']},
  ]},
  {term:'page fault',match:/\bpage faults?\b/i,senses:[
    {when:'操作系统、虚拟内存',cue:/\b(?:memory|Linux|kernel|handler|virtual pages?)\b/i,prefer:'缺页异常或缺页中断',avoid:['网页错误','页面错误']},
  ]},
  {term:'tab completion',match:/\btab completion\b/i,senses:[
    {when:'代码编辑器内按 Tab 键补全',cue:/\b(?:editor|coding|code|IDE|AI)\b/i,prefer:'代码补全',avoid:['标签页补全','标签页自动补全']},
    {when:'命令行补全命令或路径',cue:/\b(?:terminal|shell|CLI)\b/i,prefer:'Tab 键补全',avoid:['标签页自动补全']},
    {when:'浏览器标签页操作，先核对具体对象',cue:/\b(?:browser|URL)\b/i,prefer:'按原文区分标签页和 Tab 键',avoid:['代码补全']},
  ]},
  {term:'transposed',match:/\btransposed?\b/i,senses:[
    {when:'矩阵或行列互换的比喻',cue:/\b(?:matrix|matrices|rows?|columns?)\b/i,prefer:'转置',avoid:['颠覆']},
  ]},
  {term:'heterogeneous',match:/\bheterogeneous\b/i,senses:[
    {when:'不同类型的组件协作',cue:/\b(?:platforms?|systems?|computing|clusters?|hardware)\b/i,prefer:'异构',avoid:['异步']},
  ]},
  {term:'fresh fuzz cache',match:/\bfresh fuzz cache\b/i,senses:[
    {when:'模糊测试每次使用新缓存，未交代具体操作',cue:/\bfresh fuzz cache\b/i,prefer:'全新的模糊测试缓存',avoid:['清空','模糊缓存']},
  ]},
];

export function refersToModelTokens(text:string,metered=false){
  return (metered||/\b(?:input|output|prompt|completion|reasoning|sonnet|llm) tokens?\b|\bin token costs?\b/i.test(text))
    &&!/\b(?:access|auth|authentication|bearer|session|security|crypto|blockchain|jwt|oauth)\b/i.test(text);
}

const units=new Map(Object.entries({input:'输入',output:'输出',prompt:'提示词',completion:'补全',reasoning:'推理'}));
export function tokenPhrases(lines:string[]){
  const terms:Record<string,string>={};
  for(const line of lines){
    if(!refersToModelTokens(line))continue;
    for(const [phrase,word] of line.toLowerCase().matchAll(/\b(\w+) tokens?\b/g)){
      const name=units.get(word!);
      if(name)terms[phrase]=name+' token';
    }
  }
  return terms;
}

function matchingSenses(senses:Sense[],text:string,nearby:string){
  const local=senses.filter(s=>s.cue.test(text));
  return local.length?local:senses.filter(s=>s.cue.test(nearby));
}

export function termAdvice(text:string,nearby:string,limit=10){
  let remaining=limit;
  return entries.flatMap(({term,match,senses})=>{
    if(!remaining||!match.test(text))return [];
    const matched=matchingSenses(senses,text,nearby);
    // 同一词的候选要成组保留，不能因截断多义词而暗示只有一种译法。
    const candidates=matched.length?matched:senses;
    if(candidates.length>remaining)return [];
    remaining-=candidates.length;
    return candidates.map(({when,prefer,avoid})=>({term,when,prefer,avoid}));
  });
}

export function suspectTerm(source:string,translation:string,nearby:string){
  for(const {match,senses} of entries){
    const token=source.match(match)?.[0];
    if(!token)continue;
    const applicable=matchingSenses(senses,source,nearby);
    if(applicable.length!==1)continue;
    const {when,prefer,avoid}=applicable[0]!;
    const word=avoid.find(word=>translation.includes(word)&&!source.includes(word));
    if(word)return {source:token,translation:word,reason:'核对「'+when+'」是否适用，可参考「'+prefer+'」。'};
  }
}

// 只提取本篇给出的定义和反复出现的技术名称，模型回答不会沉淀为术语。
export function articleTerms(text:string){
  const definitions:string[]=[];
  for(const [,phrase,acronym] of text.matchAll(/\b((?:[A-Za-z][\w-]{0,28} ){2,6})\(([A-Z]{2,6})\)/g)){
    const words=phrase!.trim().split(' ').slice(-acronym!.length);
    if(words.map(word=>word[0]).join('').toUpperCase()===acronym)
      definitions.push(words.join(' ')+' ('+acronym+')');
  }
  const counts=new Map<string,number>();
  for(const [name] of text.matchAll(/\b(?:[A-Z][A-Z\d-]{1,20}|[A-Z][a-z]{1,15}[A-Z][A-Za-z\d-]{1,20})\b/g)){
    counts.set(name,(counts.get(name)??0)+1);
  }
  const repeated=[...counts].filter(([,count])=>count>1).sort((a,b)=>b[1]-a[1]).map(([name])=>name);
  return [...new Set([...definitions.filter(d=>d.length<=80),...repeated])].slice(0,8);
}
