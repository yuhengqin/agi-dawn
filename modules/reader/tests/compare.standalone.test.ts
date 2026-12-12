import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compareSnapshots} from '../archive/compare.ts';
import type {ArchiveSnapshot} from '../contracts.ts';

function snapshot(bodyHtml:string):ArchiveSnapshot{
  return {articleId:'article',id:'old',title:'Original',sourceId:'s',sourceName:'Source',author:null,
    originalUrl:'https://example.org/post',bodyRevision:1,bodyHtml,quality:'ready',status:'complete',issues:[],
    createdAt:'2026-12-01T00:00:00Z',publishedAt:null,discoveredAt:'2026-12-01T00:00:00Z',completedAt:null,
    representationHash:'test',formatVersion:1};
}
const compare=(left:string,right:string)=>compareSnapshots(snapshot(left),{...snapshot(right),id:'new'},0,0,false);

test('archive comparison distinguishes added text from replacements and retains source ordinals',()=>{
  const old='<p>First</p><p>Retry after 15 seconds.</p><p>Same</p><p>Same</p><pre>  code</pre>';
  const next='<p>First</p><p>Retry after 30 seconds.</p><p>Same</p><p>Same</p><p>New</p><pre>  code</pre>';
  const result=compare(old,next);
  assert.deepEqual([result.added,result.removed,result.skipped,result.truncated],[2,1,false,false]);
  assert.deepEqual(result.changes,[
    {before:[{block:1,text:'Retry after 15 seconds.',highlight:[12,14]}],after:[{block:1,text:'Retry after 30 seconds.',highlight:[12,14]}]},
    {before:[],after:[{block:4,text:'New',highlight:[0,3]}]},
  ]);
  assert.equal(result.before.codeBlocks,1);
  const removal=compare(next,old);
  assert.deepEqual(removal.changes,result.changes.map(({before,after})=>({before:after,after:before})));
});

test('no textual changes are inferred from layout, link targets, image data or attribution',()=>{
  const a='<p><a href="/old">Quoted</a></p><img src="data:image/png;base64,a">';
  const b='<p><strong><a href="/new">Quoted</a></strong></p><img src="data:image/png;base64,b">';
  const result=compareSnapshots(snapshot(a),{...snapshot(b),author:'New author',quality:'partial'},0,1,true);
  assert.deepEqual(result.changes,[]);
  assert.ok(result.linksChanged&&result.htmlChanged&&result.imagesChanged);
  assert.equal(result.after.missingImages,1);
  assert.equal(result.after.author,'New author');
  assert.doesNotMatch(JSON.stringify(result),/data:image|href|<strong>/);
  assert.equal(compare(a,a).htmlChanged,false);
  assert.equal(compare('<p>字</p>','<p><b>字</b></p>').added,0);
});

test('large archives bound the response, keep distant edit context and flag ambiguous repeated runs',()=>{
  const large='𠀀'.repeat(2300);
  const code=compare('<pre>'+large+'A</pre>','<pre>'+large+'B</pre>');
  const line=code.changes[0]!.after[0]!;
  assert.ok(code.truncated&&line.text.isWellFormed()&&line.text.length<=721);
  assert.equal(line.text.slice(...line.highlight),'B');
  const repeated='<p>duplicate</p>'.repeat(1400);
  const unaligned=compare('<p>a</p>'+repeated+'<p>b</p>','<p>c</p>'+repeated+'<p>d</p>');
  assert.equal(unaligned.skipped,true);
  const long=Array.from({length:2600},(_,i)=>'<p>'+i+'</p>').join('');
  const pair=compare('<p>a</p>'+long+'<p>b</p>','<p>c</p>'+long+'<p>d</p>');
  assert.deepEqual([pair.skipped,pair.added,pair.removed,pair.changes[1]!.after[0]!.block],[false,2,2,2601]);
  const rewrite=compare(long,repeated);
  assert.deepEqual([rewrite.truncated,rewrite.removed,rewrite.added],[true,2600,1400]);
  assert.equal(rewrite.changes[0]!.after.length,80);
});
