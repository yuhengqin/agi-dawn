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
