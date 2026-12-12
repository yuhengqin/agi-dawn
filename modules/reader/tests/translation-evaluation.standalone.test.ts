import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {runEvaluation} from '../../../scripts/evaluate-reader-translation.ts';
import {factualIssue,inspectTranslation} from '../translation/facts.ts';
import {articleTerms,termAdvice} from '../translation/terminology.ts';
import history from './fixtures/translation-regressions.json' with {type:'json'};
import contrasts from './fixtures/translation-contrast.json' with {type:'json'};

const cases=[...history,...contrasts];
test('the expected signal is reproducible on each historical mistake and control, with no alerts on its reference',()=>{
  for(const sample of cases){
    const issues=inspectTranslation(sample.source,sample.observed,sample.context);
    assert.ok(issues.some(f=>f.kind===sample.kind),sample.id);
    for(const finding of issues){
      assert.ok(finding.source&&sample.source.includes(finding.source),sample.id);
      assert.ok(finding.translation&&sample.observed.includes(finding.translation),sample.id);
      assert.equal(finding.level==='retry',finding.reason===factualIssue(sample.source,sample.observed),sample.id);
    }
    assert.deepEqual(inspectTranslation(sample.source,sample.reference,sample.context),[],sample.id);
  }
  const {summary}=JSON.parse(runEvaluation([]));
  assert.equal(summary.total,cases.length);
  assert.deepEqual(summary.referenceFlags,[]);assert.deepEqual(summary.missed,[]);
});

test('ambiguous contexts keep alternatives, avoid substring matches and preserve valid paraphrases',()=>{
  assert.deepEqual(termAdvice('A watermark.','').map(s=>s.prefer),['水位线','水印']);
  assert.deepEqual(termAdvice('A watermark.','',1),[]);
  assert.deepEqual(termAdvice('A user-agent header.','').map(s=>s.prefer),['用户代理']);
  assert.deepEqual(termAdvice('The reagent has been tokenized.','LLM'),[]);
  assert.deepEqual(termAdvice('A test harness.','Agents').map(s=>s.prefer),['测试框架']);
  assert.deepEqual(articleTerms('We use Key Value Cache (KVC). FlashAttention is fast. Try FlashAttention.'),
    ['Key Value Cache (KVC)','FlashAttention']);
  for(const [source,translation] of [
    ['Authenticate with an access token and count output tokens.','使用访问令牌认证，统计输出 token。'],
    ['The stream watermark differs from the image watermark.','流的水位线与图像水印含义不同。'],
    ['We use a test harness.','我们使用测试框架。'],
    ['The client calls the server.','服务器被客户端调用。'],
    ['Skip sensitive internals.','不要返回敏感的内部信息。'],
    ['We get three times the output.','产出增加到原来的三倍。'],
    ['Not only fast but also reliable.','既快又可靠。'],
    ['The rate was less than 5%.','比例不足 5%。'],
    ['The kernel handles page faults.','内核处理缺页中断。'],
    ['We used 32K input tokens.','我们使用了 3.2 万个输入 token。'],
    ['A model with 7B parameters.','一个 7B 参数模型。'],
    ['A 7B model.','一个 70 亿参数的模型。'],
    ['We processed 1.5B tokens.','我们处理了 1.5B 词元。'],
    ['We spent $3M.','我们支出 300 万美元。'],
    ['Use a browser tab completion feature.','使用浏览器标签页补全功能。'],
  ] as const)assert.deepEqual(inspectTranslation(source,translation),[],source);
  assert.equal(inspectTranslation('More than 10 requests.','少于 10 个请求。')[0]?.kind,'comparison');
  assert.equal(inspectTranslation('Cache only if permitted.','如果允许就缓存。')[0]?.kind,'condition');
  assert.equal(inspectTranslation('It costs $3 per million tokens.','价格为 3 美元。')[0]?.kind,'omission');
});

test('offline evaluation exports blind inputs and compares candidates strictly by ID, not word-for-word identity',()=>{
  const inputs=runEvaluation(['--inputs']).split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(inputs,cases.map(({id,context,source})=>({id,context,source})));
  const rows=cases.map(({id,reference})=>JSON.stringify({id,translation:id==='output-multiple'?'产出增加到原来的三倍。':reference})).reverse();
  const run=(data:string[])=>spawnSync(process.execPath,['scripts/evaluate-reader-translation.ts','--candidates','-'],
    {encoding:'utf8',input:data.join('\n')});
  const good=run(rows);
  assert.equal(good.status,0,good.stderr);
  const {summary}=JSON.parse(good.stdout);
  assert.equal(summary.flagged,0);
  assert.deepEqual(summary.cleared,cases.map(s=>s.id));
  assert.match(run(rows.slice(1)).stderr,/缺少样本/);
  assert.match(run([...rows,rows[0]!]).stderr,/重复的样本/);
  assert.match(run(['{"id":"unknown","translation":"候选"}']).stderr,/样本 ID/);
  assert.match(run(['not-json']).stderr,/有效 JSON/);
});
