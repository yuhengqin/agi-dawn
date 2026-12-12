import assert from 'node:assert/strict';
import {test} from 'node:test';
import {bodyFragments,splitFragments} from '../research/passages.ts';
import {relevance,queries} from '../research/rank.ts';
import {dimensions} from '../research/local.ts';
import {checkedAnswer} from '../research/answer.ts';

test('source ordinals survive nested lists and code, hidden content and HTML attributes are not indexed',()=>{
  const html='<h2>A <em>title</em></h2><ul><li>One<ul><li>Two</li></ul></li></ul><p hidden>Hidden</p>'
    +'<p>A<a href="/secret">BC</a><br>line</p><pre>  hello\n    world</pre><table><tr><td>One</td><td>Two</td></tr></table>';
  assert.deepEqual(bodyFragments(html),[
    {text:'A title',block:0},{text:'One',block:1},{text:'Two',block:2},{text:'ABC line',block:4},
    {text:'  hello\n    world',block:5},{text:'One Two',block:6},
  ]);
  const long='a'.repeat(519)+'\u{20000}'+'b'.repeat(2500);
  const split=splitFragments([{text:long,block:4}]);
  assert.equal(split.map(part=>part.text).join(''),long);
  assert.ok(split.every(part=>part.block===4&&part.text.length<=520&&part.text.isWellFormed()));
});

test('keyword retrieval works offline across languages, respects English words and reduces noisy notifications',async()=>{
  const [agent,checkpoint,pair]=await queries(['agent','检查点','checkpoint progress state'],false);
  assert.equal(relevance(agent!,'reagent',null,0),0);
  assert.ok(relevance(agent!,'训练智能体',null,0)>0);
  assert.ok(relevance(checkpoint!,'persist CHECKPOINTS',null,0)>0);
  assert.equal(relevance(pair!,'the state of affairs',null,0,true),0);
  assert.ok(relevance(pair!,'checkpoint progress state',null,0,true)>0);
});

test('semantic search ignores empty rows and reads signed vectors at the passage offset',()=>{
  const query={phrase:'meaning',terms:[],projection:Float64Array.of(-1,...Array(dimensions-1).fill(0))};
  const bytes=Buffer.alloc(dimensions*2);
  bytes.writeInt8(-127,dimensions);
  assert.equal(relevance(query,'test',bytes,0),0);
  assert.ok(relevance(query,'test',bytes,1)>0);
  assert.equal(relevance(query,'test',null,1),0);
});

test('common English question words are not evidence, but literal phrases still match',async()=>{
  const [question,literal]=await queries(['What is in a checkpoint?','to be'],false);
  assert.equal(relevance(question!,'An example is in the article.',null,0),0);
  assert.ok(relevance(question!,'检查点记录了进度。',null,0)>0);
  assert.ok(relevance(literal!,'to be continued',null,0)>0);
});

test('a weaker cross-language lead can appear in search without generating a notification',()=>{
  const bytes=Buffer.alloc(dimensions);
  bytes.writeInt8(127,0);
  const query={phrase:'recover after an interruption',terms:[],projection:new Float64Array(dimensions)};
  query.projection[0]=.035;
  assert.ok(relevance(query,'进程退出后从上次进度继续',bytes,0)>0);
  assert.equal(relevance(query,'进程退出后从上次进度继续',bytes,0,true),0);
  query.projection[0]=.01;
  assert.equal(relevance(query,'无关段落',bytes,0),0);
});

test('local answers require an existing source, verbatim quote and grounded numbers, never model links',()=>{
  const passage='Cost is $3 per million tokens.';
  const valid={source:1,quote:'$3 per million tokens',answer:'每百万 token 收费 3 美元。'};
  assert.deepEqual(checkedAnswer({claims:[valid,valid]},[passage]),{claims:[valid]});
  for(const patch of [{source:2},{quote:'Cost is $5'},{quote:'Cost'},{answer:'收费 30 美元'},
    {answer:'来源 [2]'},{answer:'https://example.org/'}]){
    assert.deepEqual(checkedAnswer({claims:[{...valid,...patch}]},[passage]),{claims:[]});
  }
  assert.throws(()=>checkedAnswer({claims:[{bad:'input'}]},[passage]),/格式/);
});

test('an answer may quote a subset of the figures but cannot swap the units or invent a billing basis',()=>{
  const usable=(quote:string,answer:string)=>checkedAnswer({claims:[{source:1,quote,answer}]},[quote]).claims.length>0;
  const quote='Input is $3 per million tokens. Output is $9 per million tokens.';
  assert.ok(usable(quote,'每百万输入词元的费用为 $3。'));
  assert.ok(usable(quote,'每 100 万个输入 token 收费 3 美元。'));
  assert.ok(usable('Input is $3.50 / 1M tokens.','每百万输入 token 收费 3.5 美元。'));
  assert.ok(usable('The rate dropped by 5 percentage points.','费率降低 5 个百分点。'));
  assert.ok(usable('Stored 1.5 million rows in total.','总计保存了 150 万行。'));
  for(const answer of ['每千 token 收费 3 美元。','每百万 token 收费 3 欧元。','相比以前下降 3%。','每百万 token 收费 30 美元。'])
    assert.equal(usable(quote,answer),false,answer);
  assert.equal(usable('The price is $3.','每百万 token 收费 3 美元。'),false);
  assert.equal(usable('The rate dropped by 5 percentage points.','费率下降 5%。'),false);
  assert.equal(usable('The dataset has 15 rows.','数据集有 15 万行。'),false);
});

test('token prices must bind direction, currency, cost and denominator in the same pricing clause',()=>{
  const check=(quote:string,answer:string)=>checkedAnswer({claims:[{source:1,quote,answer}]},[quote]).claims.length===1;
  const prices='Input is $3 per million tokens. Output is $9 per thousand tokens.';
  for(const bad of [
    '每千输入 token 收费 3 美元。','每百万输出 token 收费 3 美元。','输出每千词元 3 美元。',
    '每百万输入 token 收费 9 美元。','每百万输入 token 收费 3 美元，输出每百万 token 收费 9 美元。',
    '每千输入 token 收费 3 美元，每百万输出 token 收费 9 美元。','每千 token 收费 9 美元。',
    '输入收费 9 美元。','每千输出 token。输入的价格为 3 美元。','输出按每百万 token 计费。',
    '输入 token 每千收费 3 美元。','输出 token 的价格是每百万 9 美元。',
    '每千输入 token 收费 3 美元，输出每百万 token 收费 9 美元。','输入每千收费 3 美元。',
  ])assert.equal(check(prices,bad),false,bad);
  for(const good of [
    '输入每百万 token 收费 3 美元。','每 1,000 个输出词元的费用是 $9。',
    '输出收费 9 美元 / 1K tokens，输入收费 3 美元 / 1M tokens。',
    '输入 3 美元/百万 token；输出 9 美元/千 token。','每百万输入 token，价格是 3 美元。',
    '输入 token 每百万收费 3 美元。','输出词元的价格是每千 9 美元。','输入收费 3 美元。',
  ])assert.ok(check(prices,good),good);
  for(const [quote,answer] of [
    ['Input: USD 3.50 / 1M tokens, output: EUR 9 / 1K tokens.','每 100 万输入 token 收费 3.5 美元。'],
    ['$3 per million input tokens and $9 per thousand output tokens.','输出每千 token 收费 9 美元。'],
    ['输入每百万词元 3 美元，输出每千词元 9 美元。','Output costs USD 9 per 1000 tokens.'],
    ['Inputs cost $3 per million tokens. Outputs cost $9 per million tokens.','每百万输出 token 收费 9 美元。'],
    ['The fee is $3 per million tokens.','每百万 token 收费 3 美元。'],
    ['每百万输入 token 3 美元，每百万输出 token 9 美元。','每一百万输入词元收取 3 美元。'],
    ['输出 token 每千 9 美元，输入 token 每百万 3 美元。','Output costs USD 9 per 1000 tokens.'],
    ['$3 per one million cached input tokens.','每一百万缓存输入 token 的费用是 3 美元。'],
  ] as const)assert.ok(check(quote,answer),quote);
  for(const [quote,answer] of [
    ['Input costs $3 per million tokens and output costs $9 per million tokens.','每百万输入词元收费 9 美元。'],
    ['Input costs $3 per million tokens, output costs €3 per thousand tokens.','每千输出 token 收费 3 美元。'],
    ['Input and output cost $3 and $9 per million tokens.','每百万输入 token 价格为 3 美元。'],
    ['Input and output cost $3 and $9 per million tokens.','每百万 token 收费 9 美元。'],
    ['The fee is $3 per million tokens.','每百万输出 token 价格为 3 美元。'],
    ['The setup price is $3. Tokens cost $9 per thousand tokens.','每千 token 价格为 3 美元。'],
    ['Input is $3 per million tokens.','每百万输入和输出 token 均收费 3 美元。'],
    ['Cached input is $3 per million tokens.','输入每百万 token 价格为 3 美元。'],
  ] as const)assert.equal(check(quote,answer),false,quote);
});
