import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as cheerio from 'cheerio';
import {translateHtml} from '../translation/body.ts';
import {factualIssue} from '../translation/quality.ts';
import samples from './fixtures/translation-regressions.json' with {type:'json'};

test('copied English prose remains available but is not reported as complete Chinese translation',async()=>{
  const html='<p>This paragraph explains the production system and its operational constraints in detail.</p>';let calls=0;
  const result=await translateHtml(html,async parts=>{calls++;return {t:parts,receiptId:calls};});
  assert.equal(result.complete,false);assert.match(result.html,/operational constraints/);assert.equal(calls,2);
});

test('Chinese prose and short technical names may correctly remain unchanged',async()=>{
  const result=await translateHtml('<h2>GPT-5.4</h2><p>这是已有的中文正文。</p>',async parts=>({t:parts,receiptId:1}));
  assert.equal(result.complete,true);assert.match(result.html,/GPT-5.4/);
});

test('only rejected segments get a corrective request with their own validation failure',async()=>{
  const source=['<p>Good.</p>','<p>Run <code>vsock</code>.</p>','<p>See <a href="https://example.org/docs">docs</a>.</p>',
    '<h2>Introduction</h2>','<p>Hosted tools</p>','<p>Another paragraph.</p>'].join('');
  let calls=0;
  const result=await translateHtml(source,async(parts,retry)=>{
    calls++;
    if(calls===1)return {t:['已译。','运行 ⟦0⟧⟦0⟧。','查阅文档。','Introduction','托管工具。}]}',''],receiptId:1};
    assert.equal(parts.length,5);
    const reasons=retry?.retryReasons;
    assert.ok(Array.isArray(reasons),'the retry includes one reason per rejected segment');
    assert.equal(reasons.length,parts.length);
    assert.match(reasons[0]!,/重复.*⟦0⟧|⟦0⟧.*重复/);
    assert.match(reasons[1]!,/缺少.*L0|L0.*缺失/);
    assert.match(reasons[2]!,/原文未译成中文/);
    assert.match(reasons[3]!,/JSON/);
    assert.match(reasons[4]!,/空/);
    return {t:['运行 ⟦0⟧。','查阅 <a id="L0">文档</a>。','引言','托管工具','另一段。'],receiptId:2};
  });
  assert.equal(calls,2);
  assert.equal(result.complete,true);
  assert.match(result.html,/<code>vsock<\/code>/);
  assert.match(result.html,/href="https:\/\/example.org\/docs"/);
});

test('wrong response counts explain a split and a successful half stays translated',async()=>{
  const calls:string[][]=[];
  const result=await translateHtml('<p>First.</p><p>Second.</p><p>Third.</p>',async(parts,retry)=>{
    calls.push(parts);
    if(calls.length===1)return {t:['只有一条，不能对应原文。'],receiptId:1};
    const reasons=retry?.retryReasons;
    assert.ok(Array.isArray(reasons));
    assert.equal(reasons.length,parts.length);
    for(const reason of reasons)assert.match(reason,/数量|条数/);
    return {t:parts[0]==='Third.'?['第三段。']:null,receiptId:calls.length};
  });
  assert.deepEqual(calls,[['First.','Second.','Third.'],['First.','Second.'],['Third.'],['First.','Second.'],['First.'],['Second.']]);
  assert.equal(result.complete,false);
  assert.match(result.html,/<p>First\.<\/p><p>Second\.<\/p><p>第三段。<\/p>/);
});
test('a literal documentation URL is not mistaken for an untranslated English sentence',async()=>{
  const html='<p><a href="https://www.erlang.org/doc/apps/dialyzer/dialyzer.html">https://www.erlang.org/doc/apps/dialyzer/dialyzer.html</a></p>';
  const result=await translateHtml(html,async parts=>({t:parts,receiptId:1}));assert.equal(result.complete,true);assert.match(result.html,/href="https:\/\/www.erlang.org/);
});

test('unsourced JSON delimiter pollution is retried while real JSON code is preserved',async()=>{
  let calls=0;
  const result=await translateHtml('<h2>Hosted tools</h2><pre><code>{"enabled":true}</code></pre>',async parts=>{calls++;return {t:parts.map(()=>calls===1?'托管工具。}]}':'托管工具'),receiptId:calls};});
  assert.equal(calls,2);assert.equal(result.complete,true);assert.match(result.html,/<h2>托管工具<\/h2>/);assert.match(result.html,/\{"enabled":true\}/);
});

test('a repaired body reuses matching verified wording and translates only new segments',async()=>{
  const old='<p>The deployment has a stable interface.</p><p>Existing explanation.</p>';
  const translation='<p>部署具有稳定的接口。</p><p>现有说明。</p>';
  const html=old+'<p>Newly recovered explanation.</p>';const sent:string[][]=[];
  const result=await translateHtml(html,async parts=>{sent.push(parts);return {t:parts.map(()=> '新恢复的说明。'),receiptId:1};},{sourceHtml:old,translatedHtml:translation});
  assert.equal(sent.length,1);assert.equal(sent[0]!.length,1);assert.match(sent[0]![0]!,/Newly recovered/);
  assert.match(result.html,/部署具有稳定的接口/);assert.match(result.html,/新恢复的说明/);assert.equal(result.complete,true);
});

test('old copied English and polluted headings are not reused as verified translations',async()=>{
  const source='<h2>Hosted tools</h2><p>This complete paragraph remains in English even though it should have been translated.</p>';
  const previous='<h2>托管工具。}]}</h2><p>This complete paragraph remains in English even though it should have been translated.</p>';
  let sent=0;const result=await translateHtml(source,async parts=>{sent+=parts.length;return {t:parts.map((_,i)=>i?'这一段现在已翻译。':'托管工具'),receiptId:1};},{sourceHtml:source,translatedHtml:previous});
  assert.equal(sent,2);assert.equal(result.complete,true);assert.doesNotMatch(result.html,/remains in English|\}\]\}/);
});
test('model names in a description list are assessed independently from prose',async()=>{
  const html='<dl><dt>GPT-6 Astra Ultra</dt><dd>$109.06</dd><dt>GPT-6.1 Sol Ultra</dt><dd>$15.12</dd><dt>GPT-6.1 Sol Medium</dt><dd>$5.27</dd></dl>';
  const result=await translateHtml(html,async parts=>({t:parts,receiptId:1}));assert.equal(result.complete,true);assert.match(result.html,/GPT-6 Astra Ultra/);assert.match(result.html,/109.06/);
});
test('table wording is translated within each cell while row and column structure stays local',async()=>{
  const html='<table><thead><tr><th>Method</th><th>Cost</th></tr></thead><tbody><tr><td><p>Full harness</p></td><td>$200</td></tr></tbody></table>';
  const result=await translateHtml(html,async parts=>{assert(parts.every(part=>!/<(?:thead|tbody|tr|td|th)[ >]/.test(part)));return {t:parts.map(part=>part.replace('Method','方法').replace('Cost','成本').replace('Full harness','完整框架')),receiptId:1};});
  const $=cheerio.load(result.html);assert.equal(result.complete,true);assert.equal($('tr').length,2);assert.equal($('th').eq(0).text(),'方法');assert.equal($('td').eq(0).text(),'完整框架');assert.equal($('td').eq(1).text(),'$200');
});

test('ordinary short English headings cannot be returned unchanged as complete translations',async()=>{
  let calls=0;
  const result=await translateHtml('<h2>Introduction</h2><h3>What Are Export Workloads?</h3>',async parts=>({t:parts,receiptId:++calls}));
  assert.equal(result.complete,false);assert.equal(calls,2);
  assert.match(result.html,/Introduction/);
});

test('untranslated and partially copied German prose gets language-neutral feedback',async()=>{
  const text='Das elektrische Feld im Spalt zwischen den Platten ist…';
  let calls=0;
  const result=await translateHtml('<p>'+text+'</p><p>'+text+'</p>',async(parts,retry)=>{
    calls++;
    if(retry){
      assert.match(retry.retryReasons[0]!,/原文未译成中文/);
      assert.match(retry.retryReasons[1]!,/整段照抄原文/);
      for(const reason of retry.retryReasons)assert.doesNotMatch(reason,/英文/);
    }
    return {t:[parts[0]!,'中文'+parts[1]!],receiptId:calls};
  });
  assert.equal(calls,2);assert.equal(result.complete,false);assert.match(result.html,/Das elektrische Feld/);
});

test('product labels and genuine translations retaining technical terms are accepted',async()=>{
  const result=await translateHtml('<h2>Claude Code</h2><h3>Introduction</h3><p>Use the PostgreSQL query planner to optimize production queries.</p>',async parts=>({t:parts.map(part=>part==='Introduction'?'引言':part.startsWith('Use the')?'使用 PostgreSQL 查询规划器优化生产查询。':part),receiptId:1}));
  assert.equal(result.complete,true);assert.match(result.html,/Claude Code/);assert.match(result.html,/使用 PostgreSQL/);
});

test('publisher names, people and project names are not rejected as untranslated prose',async()=>{
  const html='<p>The Register · Thomas Claburn</p><h2>underclass</h2><h2>preflight</h2>';
  const result=await translateHtml(html,async parts=>({t:parts,receiptId:1}));
  assert.equal(result.complete,true);assert.match(result.html,/The Register/);
});

test('changed costs, percentages and added markup are corrected individually, valid localized amounts pass',async()=>{
  const source=['It costs $3 per million tokens.','Errors fell by 8.5%.','A total of 1.5 million records.',
    'Read <em>the instructions</em>.','The data cover 1,000 examples.','Read this file.'];
  const drafts=['每百万 token 费用为 30 美元。','错误减少了 85%。','总计 150 万条记录。','阅读说明。','数据覆盖 1000 个样本。','阅读此文件。<img src="https://untrusted.invalid/file">'];
  let calls=0;
  const result=await translateHtml(source.map(text=>'<p>'+text+'</p>').join(''),async(parts,retry)=>{
    calls++;
    if(!retry)return {t:drafts,receiptId:1};
    assert.deepEqual(parts,[source[0],source[1],source[3],source[5]]);
    assert.match(retry.retryReasons[0]!,/数字|数值/);assert.match(retry.retryReasons[1]!,/数字|数值/);
    assert.match(retry.retryReasons[2]!,/标签/);
    return {t:['每百万 token 费用为 3 美元。','错误减少了 8.5%。','阅读<em>操作说明</em>。','阅读此文件。'],receiptId:2};
  });
  assert.equal(calls,2);assert.equal(result.complete,true);
  assert.doesNotMatch(result.html,/untrusted|30 美元|85%/);
  assert.match(result.html,/150 万/);
});

test('factual checks accept translated units and the edited reference corpus while catching specific past mistakes',()=>{
  for(const sample of samples)assert.equal(factualIssue(sample.source,sample.reference),undefined,sample.id);
  for(const sample of samples.filter(item=>['model-token-cost','tab-completion','weight-availability'].includes(item.id)))
    assert.ok(factualIssue(sample.source,sample.observed),sample.id);
  assert.equal(factualIssue('USD 1.5 million, 8.2 percent','150 万美元，8.2%'),undefined);
  assert.equal(factualIssue('An increase of 3 percentage points.','增长 3 个百分点。'),undefined);
  assert.ok(factualIssue('Price $200','售价 200 欧元'));
  assert.ok(factualIssue('The price is unchanged.','价格维持在 100 美元。'));
  assert.ok(factualIssue('Limit 400 tokens.','限制 40 个 token。'));
});

test('model prices keep their billing basis and percentage points remain distinct from percentages',async()=>{
  const price='Input now costs $3 per million tokens.';
  assert.match(factualIssue(price,'输入现在每百万令牌成本为 $3')!,/token/);
  assert.ok(factualIssue(price,'每千个输入 token 费用为 3 美元。'));
  assert.ok(factualIssue('The rate fell by 5 percentage points.','费率降低了 5%。'));
  assert.ok(factualIssue('The rate fell by 5%.','费率降低了 5 个百分点。'));
  assert.equal(factualIssue('Use an access token for authentication.','使用访问令牌完成认证。'),undefined);
  assert.equal(factualIssue('Each crypto token costs $2.','每个加密代币的价格为 2 美元。'),undefined);
  assert.equal(factualIssue(price,'每 100 万个输入 token 费用为 3 美元。'),undefined);
  assert.equal(factualIssue('Pricing is $3 / 1M input tokens.','每百万输入 token 收费 3 美元。'),undefined);
  assert.equal(factualIssue('Pricing is $3 / 1M input tokens.','每 100 万个输入 token 收费 3 美元。'),undefined);
  assert.ok(factualIssue('Pricing is $3 / 1M input tokens.','每 1000 个输入 token 收费 3 美元。'));
  let sent=0;
  const result=await translateHtml('<p>'+price+'</p><p>Retain your access token.</p>',async(parts,retry)=>{
    if(!sent++)return {t:['每百万代币的费用为 3 美元。','请保留你的访问令牌。'],receiptId:1};
    assert.deepEqual(parts,[price]);assert.match(retry!.retryReasons[0]!,/token/);
    return {t:['每百万输入 token 费用为 3 美元。'],receiptId:2};
  });
  assert.equal(sent,2);assert.equal(result.complete,true);
  assert.match(result.html,/每百万输入 token/);assert.match(result.html,/访问令牌/);
});

test('long articles share a bounded outline, surrounding prose and relevant terminology without protected payloads',async()=>{
  const html='<h2>Context engineering</h2><p>Use prompt caching and <code>private-code-sample</code>.</p>'+
    '<p>'+('A useful example. '.repeat(190))+'</p><h2>Next example</h2><p>Keep the context window small.</p>';
  const seen:unknown[]=[];
  const result=await translateHtml(html,async(parts,_retry,context)=>{
    seen.push(context);
    return {t:parts.map(part=>part.includes('⟦0⟧')?'使用提示词缓存与 ⟦0⟧。':'这是翻译好的示例内容。'),receiptId:seen.length};
  });
  assert.equal(result.complete,true);assert.ok(seen.length>1);
  for(const item of seen){
    const text=JSON.stringify(item);assert.match(text,/Context engineering/);assert.match(text,/Next example/);
    assert.match(text,/提示词缓存/);assert.doesNotMatch(text,/private-code-sample|⟦0⟧/);assert.ok(text.length<2200);
  }
  assert.match(JSON.stringify(seen.at(-1)),/useful example/);
});

test('hyphenated model counts keep the multiplier without converting product names, bytes or temperatures',async()=>{
  for(const [source,correct,wrong] of [
    ['A 7B-parameter model.','一个 70 亿参数的模型。','一个 7 参数的模型。'],
    ['A 32K-token window.','一个 3.2 万个 token 的窗口。','一个 32 个 token 的窗口。'],
    ['A 1.5B‑parameter model.','一个 15 亿参数的模型。','一个 1.5 个参数的模型。'],
    ['A 2M-token limit.','上限为 200 万个 token。','上限为 2 个 token。'],
  ] as const){
    const html='<p>'+source+'</p>';
    let calls=0;
    const good=await translateHtml(html,async()=>({t:[correct],receiptId:++calls}));
    assert.equal(good.complete,true,source);assert.equal(calls,1);assert.equal(good.html,'<p>'+correct+'</p>');
    const bad=await translateHtml(html,async()=>({t:[wrong],receiptId:++calls}));
    assert.equal(bad.complete,false,source);assert.equal(calls,3);assert.equal(bad.html,html);
  }
  for(const [source,translated] of [
    ['The Qwen-7B model.','模型 Qwen-7B。'],['Use an A100 GPU.','使用 A100 GPU。'],
    ['Use a 32KB buffer.','使用 32 KB 缓冲区。'],['Read a 32B-byte block.','读取 32 字节块。'],
    ['We measured 300K.','测得 300 开尔文。'],['A 300K-temperature test.','300 开尔文的温度测试。'],
  ] as const)assert.equal(factualIssue(source,translated),undefined,source);
});

test('an independent review gets only validated drafts and cannot introduce new facts or erase protected text',async()=>{
  const html='<p>It costs $9.</p><p>Read <code>tool</code>.</p><p>A valid sentence.</p>';
  const result=await translateHtml(html,async()=>({t:['费用为 9 美元。','阅读 ⟦0⟧。','有效句子。'],receiptId:11}),undefined,
    async(source,drafts)=>{
      assert.deepEqual(source,['It costs $9.','Read ⟦0⟧.','A valid sentence.']);
      assert.deepEqual(drafts,['费用为 9 美元。','阅读 ⟦0⟧。','有效句子。']);
      return {t:['费用为 90 美元。','阅读工具。','一句完整的话。'],receiptId:12};
    });
  assert.equal(result.complete,false);assert.deepEqual(result.receiptIds,[11,12]);
  assert.match(result.html,/It costs \$9/);assert.match(result.html,/<code>tool<\/code>/);
  assert.match(result.html,/一句完整的话/);assert.doesNotMatch(result.html,/90 美元/);
});

test('section context disambiguates a repeated term even on a sparse retry, without leaking protected material',async()=>{
  const html='<h2>Event streams</h2><h3>Late events</h3><p>The watermark advances.</p>'+
    '<p>Key Value Cache (KVC) is reused. <code>hiddenPayload</code></p>'+
    '<h2>Image processing</h2><p>Add a watermark.</p><p>See <a href="https://hidden.invalid">KVC</a>.</p>';
  let calls=0;
  const result=await translateHtml(html,async(parts,retry,context)=>{
    calls++;
    const data=JSON.stringify(context);
    assert.doesNotMatch(data,/hiddenPayload|hidden\.invalid|⟦0⟧/);
    assert.match(data,/Key Value Cache/);
    if(!retry)return {t:['事件流','迟到事件','','重复使用键值缓存（KVC）。⟦0⟧','图像处理','','参见 <a id="L0">KVC</a>。'],receiptId:1};
    assert.deepEqual(parts,['The watermark advances.','Add a watermark.']);
    const {sections,articleTerms}=JSON.parse(data);
    assert.ok(articleTerms.some((term:string)=>term.includes('Key Value Cache (KVC)')));
    assert.deepEqual(sections.map((s:{from:number})=>s.from),[1,2]);
    assert.deepEqual(sections[0].path,['Event streams','Late events']);
    assert.deepEqual(sections[1].path,['Image processing']);
    assert.deepEqual(sections.map((section:{senses:{prefer:string}[]})=>section.senses.map(s=>s.prefer)),[['水位线'],['水印']]);
    return {t:['水位线向前推进。','添加水印。'],receiptId:2};
  });
  assert.equal(result.complete,true);assert.equal(calls,2);
});

test('review evidence identifies suspect clauses without billing a retry for a heuristic or forcing a rewrite',async()=>{
  const source=['The client calls the server.','Only if the cache is warm, we skip the read.','The model does not store prompts.'];
  const drafts=['服务器调用客户端。','我们跳过读取。','模型会保存提示词。'];
  const html=source.map(text=>'<p>'+text+'</p>').join('');
  let calls=0;
  const answer=async()=>({t:drafts,receiptId:++calls});
  const initial=await translateHtml(html,answer);
  assert.equal(calls,1);assert.equal(initial.complete,true);
  assert.deepEqual(initial.checks.map(check=>check.kind),['subject','condition','negation']);
  const reviewed=await translateHtml(html,answer,undefined,async(parts,received,context)=>{
    assert.deepEqual(parts,source);assert.deepEqual(received,drafts);
    const {checks}=JSON.parse(JSON.stringify(context));
    assert.deepEqual(checks.map((c:{segment:number;kind:string})=>[c.segment,c.kind]),[[1,'subject'],[2,'condition'],[3,'negation']]);
    for(const check of checks){
      assert.ok(source[check.segment-1]!.includes(check.source));
      assert.ok(drafts[check.segment-1]!.includes(check.translation));
    }
    return {t:['客户端调用服务器。','只有缓存预热后，我们才会跳过读取。','模型不存储提示词。'],receiptId:++calls};
  });
  assert.equal(calls,3);assert.equal(reviewed.complete,true);
  assert.deepEqual(reviewed.checks,[]);
  assert.match(reviewed.html,/模型不存储提示词/);
});

test('batches share sampled prose and definitions only from this revision and the eligible character range',async()=>{
  const html=['We use Key Value Cache (KVC).','Background. '.repeat(300),'KVC reduces memory use.',
    'Results. '.repeat(420),'The sample ends here.','Excluded term: '.repeat(4100),'Beyond the limit.']
    .map(line=>'<p>'+line+'</p>').join('');
  let calls=0;
  const result=await translateHtml(html,async(parts,_retry,context)=>{
    assert.equal(context.middle,'KVC reduces memory use.');
    assert.equal(context.closing,'The sample ends here.');
    assert.ok(context.articleTerms.includes('Key Value Cache (KVC)'));
    assert.doesNotMatch(JSON.stringify({parts,context}),/Excluded term|Beyond the limit/);
    return {t:parts.map(()=>'按当前版本翻译。'),receiptId:++calls};
  });
  assert.ok(calls>1);assert.equal(result.complete,false);assert.equal(result.segments,5);
  assert.match(result.html,/Beyond the limit/);
});
