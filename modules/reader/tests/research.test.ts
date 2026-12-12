import '../../../tests/setup.ts';
import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import postgres from 'postgres';
import {buildApp} from '../../../apps/api/src/app.ts';
import {config} from '@agidawn/backend/config';
import {sql,closeDb} from '@agidawn/backend/db';
import {installModules} from '@agidawn/backend/modules';
import {endSession,passwordLogin,SESSION_COOKIE,sessionPrincipal} from '@agidawn/backend/admin/auth';
import {upsertMaterial} from '@agidawn/backend/content/materials';
import {stopBoss} from '@agidawn/backend/jobs/queue';
import reader from '../server.ts';
import {indexResearch} from '../research/indexer.ts';
import {EncoderFailure} from '../research/local.ts';
import {answerResearch} from '../research/answer.ts';
import {currentSnapshot} from '../archive/snapshots.ts';
import {verify} from '../../../.agents/skills/agidawn-research/scripts/verify.ts';
import type {ResearchHit,ResearchProgress,ResearchResults,ResearchWorkspace} from '../contracts.ts';

installModules([reader]);
const app=await buildApp();
const source='research-source',base='/api/admin/reader',questions=base+'/questions',search=base+'/research';
let headers:{cookie:string;'x-csrf-token':string};
before(async()=>{
  config.devAdmin=null;config.adminPassword='local-research-test';
  const {token}=await passwordLogin(config.adminPassword,'/admin/reader','test');
  const cookie=SESSION_COOKIE+'='+token;
  headers={cookie,'x-csrf-token':(await sessionPrincipal(cookie))!.csrf};
  await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES(${source},'Research','rss',false)`;
});
after(async()=>{await app.close();await stopBoss();await closeDb();});
const save=(slug:string,body:string)=>upsertMaterial({sourceId:source,title:'Fixture '+slug,url:'https://example.org/'+slug,
  bodyHtml:'<h2>Design</h2><p>'+body+'</p>',bodyText:'Design '+body,bodyStatus:'ok',via:'fetch'});
const post=(url:string,payload:object,method:'POST'|'PUT'|'PATCH'|'DELETE'='POST')=>app.inject({method,url,payload,headers});
const results=async(question:string,scope='all')=>{
  const res=await post(search,{question,scope});assert.equal(res.statusCode,200,res.body);
  assert.equal(res.headers['cache-control'],'no-store');return res.json<ResearchResults>();
};
const ref=({key,fingerprint,part}:ResearchHit)=>({key,fingerprint,part});

test('research commands are private, validate inputs and require a fresh owner session and CSRF',async()=>{
  for(const url of [search,questions,search+'/answer']){
    assert.equal((await app.inject({method:'POST',url,payload:{question:'private question'}})).statusCode,401);
    assert.equal((await app.inject({method:'POST',url,headers:{cookie:headers.cookie},payload:{question:'private question'}})).statusCode,403);
    for(const question of [' ', 'q'.repeat(301),'bad\0query'])assert.equal((await post(url,{question})).statusCode,400);
  }
  assert.equal((await app.inject(questions)).statusCode,401);
  assert.equal((await post(search,{question:'test',scope:'private-user'})).statusCode,400);
});

test('answers resolve identifiers on the server and discard the result if a private note changes while generating',async()=>{
  const {articleId}=await save('local-answer','A controlled example.');
  const path=base+'/articles/'+articleId+'/note';
  const text='专题答疑的旧证据';
  await post(path,{text,expectedVersion:0},'PUT');
  const cited=ref((await results(text,'notes')).items[0]!);
  const request={question:'专题答疑',refs:[cited]};
  const ask=search+'/answer';
  assert.equal((await post(ask,{...request,refs:[]})).statusCode,400);
  assert.equal((await post(ask,{...request,refs:[cited,cited]})).statusCode,400);
  assert.equal((await post(ask,{...request,refs:[{...cited,text:'browser supplied'}]})).statusCode,400);
  assert.equal((await post(ask,request)).statusCode,503);
  await assert.rejects(answerResearch(request,undefined,async input=>{
    assert.deepEqual(input,{question:request.question,passages:[{source:1,text}]});
    await post(path,{text:'新证据',expectedVersion:1},'PUT');
    return {claims:[{source:1,quote:text,answer:'当前结论'}]};
  }),/所选材料已更新/);
  const response=await post(ask,request);assert.equal(response.statusCode,409);
  assert.doesNotMatch(response.body,/专题答疑的旧证据|新证据/);
});

test('live and indexed searches only find current originals, while existing citations still resolve privately',async()=>{
  const {articleId}=await save('history','Persist checkpoints to resume after an interruption.');
  const first=await currentSnapshot(articleId);assert.ok(first);
  const cited=(await results('检查点')).items[0]!;
  assert.equal(cited.key,'archive:'+first.id);
  assert.equal(cited.block,1);
  const path=base+'/articles/'+articleId;
  await post(path+'/note',{text:'专用笔记暗号',expectedVersion:0},'PUT');
  const mark=(await post(path+'/annotations',{start:0,end:4,quote:'私人摘录',color:'yellow',note:'选区想法',bodyKey:'1'.repeat(64)})).json();
  const linked=ref((await results('选区想法')).items[0]!);
  const context=await post(path+'/excerpt',linked);
  assert.equal(context.statusCode,200,context.body);assert.equal(context.json().mark.id,mark.id);
  await save('history','This edition only discusses automated testing.');
  const current=await currentSnapshot(articleId);assert.ok(current);
  for(let pass=0;pass<2;pass++){
    assert.equal((await results('检查点')).items.length,0);
    assert.equal((await results('checkpoints','articles')).items.length,0);
    const archive=await results('automated testing','articles');
    assert.equal(archive.model,'absent');assert.equal(archive.items[0]?.key,'archive:'+current.id);
    assert.equal(archive.items[0]?.block,1);assert.equal(archive.items[0]?.revision,current.bodyRevision);
    assert.deepEqual((await post(path+'/excerpt',ref(cited))).json().hit,cited);
    assert.equal((await results('笔记暗号','notes')).items[0]?.field,'note');
    assert.equal((await results('选区想法')).items[0]?.field,'mark');
    assert.equal((await results('私人摘录','articles')).items.length,0);
    assert.equal((await results('检查点','notes')).items.length,0);
    const indexed=await indexResearch();assert.equal(indexed.indexed>0,pass===0);
  }
  const pub=await app.inject('/api/site/items/'+articleId);
  assert.equal(pub.json().body,null);assert.doesNotMatch(pub.body,/专用笔记暗号|私人摘录|选区想法|checkpoints/);
  await post(path+'/note',{text:'已修改',expectedVersion:1},'PUT');
  await post(path+'/annotations/'+mark.id,{expectedVersion:1},'DELETE');
  assert.equal((await post(path+'/excerpt',linked)).statusCode,409);
  assert.equal((await sql`SELECT document_key FROM reader_research_index WHERE document_key=ANY(${['note:'+articleId,'mark:'+mark.id]}::text[])`).length,0);
  assert.equal((await results('笔记暗号')).items.length,0);assert.equal((await results('私人摘录')).items.length,0);
});

test('pins and exports preserve original attribution when a new search no longer finds the old text',async()=>{
  const sourceId='archive-attribution',url='https://example.org/attribution';
  await sql`INSERT INTO sources(id,name,kind) VALUES(${sourceId},'Earlier journal','rss')`;
  const input={sourceId,url,author:'First author',title:'First paper',bodyText:'Vaultproof evidence',bodyHtml:'<p>Vaultproof evidence</p>',bodyStatus:'ok' as const,via:'fetch' as const};
  const {articleId}=await upsertMaterial(input);
  const first=await currentSnapshot(articleId);assert.ok(first);
  const hit=(await results('Vaultproof')).items[0]!;
  const topic=(await post(questions,{question:'文章出处去哪里核对'})).json<ResearchWorkspace>().question;
  const path=questions+'/'+topic.id;
  assert.equal((await post(path,{expectedVersion:1,pins:[ref(hit)]},'PATCH')).statusCode,200);
  await sql`UPDATE sources SET name='Later journal' WHERE id=${sourceId}`;
  await sql`UPDATE articles SET author='Later author',published_at='2026-12-09T01:00:00Z' WHERE id=${articleId}`;
  await upsertMaterial({...input,title:'Second paper',author:'Later author',bodyHtml:'<p>New investigation</p>',bodyText:'New investigation'});
  await indexResearch();
  assert.equal((await results('Vaultproof')).items.length,0);
  assert.equal(hit.title,'First paper');assert.equal(hit.source,'Earlier journal');assert.equal(hit.author,'First author');
  assert.equal(hit.publishedAt,null);assert.equal(hit.archivedAt,first.createdAt);
  assert.deepEqual((await app.inject({url:path,headers})).json().pinned,[hit]);
  const markdown=await app.inject({url:path+'/notes.md',headers});
  assert.match(markdown.body,/First paper/);assert.match(markdown.body,/First author/);
  assert.doesNotMatch(markdown.body,/Later journal|Later author|Second paper/);
});

test('research follows the exact current representation even if it is older than another copy of the same revision',async()=>{
  const input={sourceId:source,url:'https://example.org/layout',title:'Layout',bodyStatus:'ok' as const,via:'fetch' as const,
    bodyText:'Typographyprobe',bodyHtml:'<p>Typographyprobe</p>'};
  const {articleId}=await upsertMaterial(input);
  const first=await currentSnapshot(articleId);assert.ok(first);
  await upsertMaterial({...input,bodyHtml:'<p><strong>Typographyprobe</strong></p>'});
  const styled=await currentSnapshot(articleId);assert.ok(styled);
  assert.equal(styled.bodyRevision,first.bodyRevision);assert.notEqual(styled.id,first.id);
  await indexResearch();
  const matches=async()=>(await results('Typographyprobe')).items.map(hit=>hit.key);
  assert.deepEqual(await matches(),['archive:'+styled.id]);
  await upsertMaterial(input);
  assert.deepEqual(await matches(),['archive:'+first.id]);
  await sql`UPDATE articles SET author='Different author' WHERE id=${articleId}`;
  assert.equal(await currentSnapshot(articleId),null);
  assert.deepEqual(await matches(),[]);
});

test('a mismatched publication cannot expose body text or a translation, even through saved research references',async()=>{
  const {articleId}=await save('source-check','Distinctiveprivatephrase.');
  const item='/api/site/items/'+articleId;
  const publicResults=async(q:string)=>(await app.inject('/api/site/articles?q='+encodeURIComponent(q))).json().total;
  await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES('another-public','Another','rss',true)`;
  await sql`UPDATE sources SET site_fulltext=true WHERE id=${source}`;
  await sql`UPDATE reader_translations SET status='translated',complete=true,body_html='<p>独立许可核实</p>' WHERE article_id=${articleId}`;
  await indexResearch();
  const hit=(await results('独立许可核实')).items[0]!;
  assert.equal(hit.field,'translation');
  const original=(await results('Distinctiveprivatephrase')).items[0]!;
  assert.equal(original.field,'archive');
  const excerpt=(value:ResearchHit)=>post(base+'/articles/'+articleId+'/excerpt',ref(value));
  const url=questions+'/'+(await post(questions,{question:'检查当前来源'})).json().question.id;
  assert.equal((await post(url,{expectedVersion:1,pins:[ref(hit),ref(original)]},'PATCH')).statusCode,200);
  const notes=async()=>(await app.inject({url:url+'/notes.md',headers})).body;
  const allowed=async()=>{
    assert.equal((await app.inject(item)).json().body.language,'translation');
    assert.equal(await publicResults('Distinctiveprivatephrase'),1);
    assert.equal(await publicResults('独立许可核实'),1);
    assert.match(await notes(),/独立许可核实/);
    assert.equal((await excerpt(hit)).statusCode,200);
  };
  await allowed();
  try{
    await sql`UPDATE publications SET source_id='another-public' WHERE article_id=${articleId}`;
    for(const permission of [false,true]){
      await sql`UPDATE sources SET site_fulltext=${permission} WHERE id=${source}`;
      const detail=(await app.inject(item)).json();
      assert.equal(detail.body,null);assert.equal(detail.bodyState.status,'not-permitted');
      assert.equal(await publicResults('Distinctiveprivatephrase'),0);
      assert.equal(await publicResults('独立许可核实'),0);
      assert.deepEqual((await results('独立许可核实')).items,[]);
      assert.equal((await excerpt(hit)).statusCode,409);
      assert.equal((await excerpt(original)).json().hit.text,original.text);
      assert.equal((await app.inject({url,headers})).json().pinned[0],null);
      assert.deepEqual((await app.inject({url:url+'/progress',headers})).json().materials,[]);
      const markdown=await notes();
      assert.doesNotMatch(markdown,/独立许可核实/);assert.match(markdown,/Distinctiveprivatephrase/);
    }
  }finally{
    await sql`UPDATE publications SET source_id=${source} WHERE article_id=${articleId}`;
    await sql`UPDATE sources SET site_fulltext=true WHERE id=${source}`;
  }
  await allowed();
});

test('only current, permitted translations can be retrieved or pinned and stale references never substitute new content',async()=>{
  const {articleId}=await save('translated','Priority queue.');
  await sql`UPDATE sources SET site_fulltext=true WHERE id=${source}`;
  await sql`UPDATE reader_translations SET status='translated',body_html='<p>优先队列样例</p>' WHERE article_id=${articleId}`;
  await indexResearch();
  const hit=(await results('优先队列')).items[0]!;assert.equal(hit.field,'translation');
  const read=()=>post(base+'/articles/'+articleId+'/excerpt',ref(hit));
  assert.equal((await read()).json().hit.text,hit.text);
  const topic=(await post(questions,{question:'研究优先队列'})).json<ResearchWorkspace>().question;
  const url=questions+'/'+topic.id;
  const pinned=await post(url,{expectedVersion:1,pins:[ref(hit)]},'PATCH');
  assert.equal(pinned.statusCode,200,pinned.body);assert.equal(pinned.json().pinned[0].text,'优先队列样例');
  await sql`UPDATE sources SET site_fulltext=false WHERE id=${source}`;
  assert.equal((await read()).statusCode,409);
  const download=await app.inject({url:url+'/notes.md',headers});
  assert.doesNotMatch(download.body,/优先队列样例/);assert.match(download.body,/来源已更新/);
  assert.deepEqual((await app.inject({url,headers})).json().pinned,[null]);
  assert.equal((await results('优先队列')).items.length,0);
  await sql`UPDATE sources SET site_fulltext=true WHERE id=${source}`;
  await sql`UPDATE reader_translations SET body_html='<p>修正过的队列</p>' WHERE article_id=${articleId}`;
  assert.deepEqual((await app.inject({url,headers})).json().pinned,[null]);
  await sql`UPDATE reader_translations SET source_html='Outdated' WHERE article_id=${articleId}`;
  assert.equal((await results('修正过的队列')).items.length,0);
});

test('tracking only delivers new matches, ignores repeat runs, and atomic edits keep private drafts out of audit logs',async()=>{
  await save('past','persistent checkpoint');
  const create=await post(questions,{question:'persistent checkpoint'});assert.equal(create.statusCode,200,create.body);
  const url=questions+'/'+create.json().question.id;
  assert.equal((await post(questions,{question:'persistent checkpoint'})).statusCode,409);
  await save('future','Record a persistent checkpoint after every action.');
  await save('unrelated','Ocean currents and storms.');
  assert.equal((await indexResearch()).matched,1);assert.equal((await indexResearch()).matched,0);
  const workspace=(await app.inject({url,headers})).json<ResearchWorkspace>();
  assert.equal(workspace.inbox.length,1);assert.equal(workspace.question.unread,1);
  const match=workspace.inbox[0]!;assert.equal(match.title,'Fixture future');
  const edit={expectedVersion:1,memo:'专题备注不进审计',pins:[ref(match)],read:[match.key.split(':')[1]],tracking:false};
  const attempts=await Promise.all([post(url,edit,'PATCH'),post(url,edit,'PATCH')]);
  assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,409]);
  const result=attempts.find(r=>r.statusCode===200)!.json<ResearchWorkspace>();
  assert.equal(result.pinned[0]?.text,match.text);assert.equal(result.question.unread,0);assert.equal(result.question.version,2);
  const file=await app.inject({url:url+'/notes.md',headers});
  assert.equal(file.statusCode,200);assert.equal(file.headers['cache-control'],'no-store');
  assert.match(file.body,/专题备注不进审计/);assert.match(file.body,/research-block-1/);
  assert.equal((await app.inject(url+'/notes.md')).statusCode,401);
  const home=await app.inject({url:search,headers});assert.doesNotMatch(home.body,/专题备注不进审计/);
  await save('paused','Persistent checkpoint is optional.');
  assert.equal((await indexResearch()).matched,0);
  assert.equal((await post(url,{expectedVersion:2,pins:[{...ref(match),part:9999}]},'PATCH')).statusCode,409);
  const audit=await sql`SELECT * FROM audit_log WHERE action LIKE 'reader.question.%'`;
  assert.ok(audit.length>0);assert.doesNotMatch(JSON.stringify(audit),/专题备注不进审计|persistent checkpoint/);
});

test('resuming a question skips the paused backlog and a new edition only reports new passages',async()=>{
  const question='removable checkpoint';
  const created=(await post(questions,{question})).json<ResearchWorkspace>();
  const url=questions+'/'+created.question.id;
  await post(url,{tracking:false,expectedVersion:1},'PATCH');
  await save('during-pause',question);
  await post(url,{tracking:true,expectedVersion:2},'PATCH');
  assert.equal((await indexResearch()).matched,0);
  const revision=(suffix:string)=>save('research-changes',question+'</p><p>'+suffix);
  await revision('one');assert.equal((await indexResearch()).matched,1);
  await revision('two');assert.equal((await indexResearch()).matched,0);
  await revision('New removable checkpoint mechanism');assert.equal((await indexResearch()).matched,1);
  const desk=(await app.inject({url,headers})).json<ResearchWorkspace>();
  assert.deepEqual(desk.inbox.map(item=>item.text),['New removable checkpoint mechanism',question]);
});

async function unavailableEncoder(block=false){
  const root=await mkdtemp(join(config.dataDir,'test-encoder-'));
  await mkdir(join(root,'runtime/bin'),{recursive:true});
  for(const name of ['tokenizer.json','model_qint8_avx512_vnni.onnx'])await writeFile(join(root,name),'invalid');
  // A local child that reads its input and fails on cue without needing Python or any model.
  const script=`#!${process.execPath}
import('node:fs').then(fs=>{
  const root=process.argv[4];
  fs.readFileSync(0);
  if(!${block})process.exit(1);
  fs.writeFileSync(root+'/running','');
  setInterval(()=>{if(fs.existsSync(root+'/finish'))process.exit(1);},10);
  setTimeout(()=>process.exit(1),10000);
});`;
  await writeFile(join(root,'runtime/bin/python'),script,{mode:0o700});
  process.env.READER_MODEL_DIR=root;
  return root;
}

test('a broken installed encoder still delivers keyword matches and records an explicit worker failure',async()=>{
  const root=await unavailableEncoder();
  try{
    const phrase='illuminated document';
    const created=(await post(questions,{question:phrase})).json<ResearchWorkspace>();
    const {articleId}=await save('unavailable-model',phrase);
    const found=await results(phrase);
    assert.equal(found.model,'failed');assert.equal(found.items[0]?.articleId,articleId);
    await assert.rejects(indexResearch(),EncoderFailure);
    const desk=(await app.inject({url:questions+'/'+created.question.id,headers})).json<ResearchWorkspace>();
    assert.deepEqual(desk.inbox.map(item=>item.text),[phrase]);
    const rows=await sql`SELECT vectors,passages FROM reader_research_index WHERE document_key=${desk.inbox[0]!.key}`;
    assert.equal(rows[0]?.vectors,null);assert.ok(rows[0]?.passages);
    await writeFile(join(root,'runtime/bin/python'),`#!${process.execPath}
import('node:fs').then(fs=>process.stdout.write(Buffer.alloc(384*JSON.parse(fs.readFileSync(0,'utf8')).length,1)));`);
    await indexResearch();
    const [restored]=await sql`SELECT octet_length(vectors) AS bytes FROM reader_research_index WHERE document_key=${desk.inbox[0]!.key}`;
    assert.equal(restored?.bytes,384*rows[0]!.passages.length);
    assert.equal((await app.inject({url:questions+'/'+created.question.id,headers})).json().question.unread,1);
    assert.equal((await sql`SELECT 1 FROM receipts`).length,0);
  }finally{delete process.env.READER_MODEL_DIR;}
});

test('logout while private responses are being prepared suppresses JSON, Markdown and streamed exports',async t=>{
  const title='locked research topic',memo='locked private memo';
  const created=(await post(questions,{question:title})).json<ResearchWorkspace>();
  const url=questions+'/'+created.question.id;
  assert.equal((await post(url,{expectedVersion:1,memo},'PATCH')).statusCode,200);
  const {articleId}=await save('locked-export','protected snapshot');
  const snapshot=await currentSnapshot(articleId);
  const zip=base+'/snapshots/'+snapshot!.id+'/export.zip';
  assert.match((await app.inject({url:url+'/notes.md',headers})).body,/locked private memo/);
  // The research home performs two reads in parallel. Keep this test lock out of the
  // application pool so logout cannot queue behind the blocked read on a small pool.
  const locker=postgres(config.databaseUrl,{max:1});
  t.after(()=>locker.end());
  for(const path of [url,url+'/notes.md',url+'/progress',questions,search,zip]){
    const table=path===zip?'reader_snapshots':'reader_questions';
    const {token}=await passwordLogin(config.adminPassword!,'/admin/reader','test');
    const cookie=SESSION_COOKIE+'='+token;
    const work=await locker.begin(async tx=>{
      await tx`LOCK TABLE ${tx(table)} IN ACCESS EXCLUSIVE MODE`;
      const request=app.inject({url:path,headers:{cookie}}).then(reply=>reply);
      let blocked=false;
      for(let i=0;i<250;i++){
        const [row]=await tx`SELECT 1 FROM pg_locks WHERE relation=${table}::regclass AND NOT granted
          AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`;
        if(row){blocked=true;break;}
        await delay(20);
      }
      assert.ok(blocked,'request reached its private read: '+path);
      await endSession(cookie);
      return {request};
    });
    const reply=await work.request;
    assert.equal(reply.statusCode,401,path);
    assert.equal(reply.headers['cache-control'],'no-store');
    assert.equal(reply.headers['content-disposition'],undefined);
    assert.match(String(reply.headers['content-type']),/json/);
    assert.doesNotMatch(reply.body,/locked private|locked research|protected snapshot/);
  }
  assert.equal((await app.inject({url,headers})).json().question.memo,memo);
  assert.equal((await app.inject({url:zip,headers})).statusCode,200);
});

test('a slow local search holds no database transaction and discards results when the session ends',async()=>{
  const phrase='stationary evidence';
  await save('slow-model',phrase);
  assert.ok(config.adminPassword);
  const {token}=await passwordLogin(config.adminPassword,'/admin/reader','test');
  const cookie=SESSION_COOKIE+'='+token,csrf=(await sessionPrincipal(cookie))!.csrf;
  const root=await unavailableEncoder(true);
  const work=app.inject({method:'POST',url:search,headers:{cookie,'x-csrf-token':csrf},payload:{question:phrase}});
  try{
    for(let count=0;count<250&&!existsSync(join(root,'running'));count++)await delay(20);
    assert.ok(existsSync(join(root,'running')));
    const held=await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction'`;
    await endSession(cookie);
    await writeFile(join(root,'finish'),'');
    const response=await work;
    assert.equal(response.statusCode,401);assert.doesNotMatch(response.body,/stationary evidence/);
    assert.equal(held.length,0);
  }finally{
    delete process.env.READER_MODEL_DIR;
    await writeFile(join(root,'finish'),'');await work;
  }
});

test('research progress compares only current article excerpts and rechecks the selection on export',async()=>{
  const sourceId='progress',question='Taskbench';
  await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES(${sourceId},'Lab','rss',true)`;
  const create=(slug:string,text:string)=>upsertMaterial({sourceId,via:'fetch',url:'https://example.org/progress/'+slug,
    title:'Experiment '+slug,author:'Editorial',bodyText:text,bodyHtml:'<p>'+text+'</p>',bodyStatus:'ok'});
  const baseline='Taskbench records every step.';
  const {articleId}=await create('first',baseline);
  const original=(await results(question,'articles')).items.find(item=>item.articleId===articleId&&item.field==='archive')!;
  await post(base+'/articles/'+articleId+'/note',{text:'privatenotematerial',expectedVersion:0},'PUT');
  const note=(await results('privatenotematerial','notes')).items[0]!;
  const {question:topic}=(await post(questions,{question})).json<ResearchWorkspace>();
  const url=questions+'/'+topic.id,progress=url+'/progress';
  const get=()=>app.inject({url:progress,headers});
  const pins=[ref(original),ref(note)];
  const saved=await post(url,{expectedVersion:1,pins,memo:'private research memo'},'PATCH');
  assert.equal(saved.statusCode,200,saved.body);
  await create('reviewed','Taskbench needs one restart.');await indexResearch();
  const inbox=(await app.inject({url,headers})).json<ResearchWorkspace>().inbox;
  assert.equal(inbox.length,1);
  assert.equal((await post(url,{expectedVersion:2,read:[inbox[0]!.key.split(':')[1]]},'PATCH')).statusCode,200);
  await create('repeat',baseline);
  const {articleId:latest}=await create('new','Taskbench now restores the log.');
  await indexResearch();
  assert.equal((await app.inject(progress)).statusCode,401);
  const raw=await get();
  assert.equal(raw.statusCode,200,raw.body);
  assert.equal(raw.headers['cache-control'],'no-store');
  assert.doesNotMatch(raw.body,/privatenotematerial|private research memo/);
  const report=raw.json<ResearchProgress>();
  assert.equal(report.materials.length,4);
  assert.equal(report.materials[0].group,'pinned');assert.equal(report.materials[1].group,'seen');
  assert.equal(report.materials.find(m=>m.group==='incoming'&&m.quote===baseline)?.sameAs,1);
  const selected=report.materials.find(m=>m.quote.includes('restores'))!;
  assert.equal(selected.sameAs,null);assert.equal(selected.group,'incoming');
  const payload={fingerprint:report.fingerprint,numbers:[selected.number]};
  assert.equal((await app.inject({method:'POST',url:progress,headers:{cookie:headers.cookie},payload})).statusCode,403);
  for(const numbers of [[],[0],[88],[1,1]])assert.equal((await post(progress,{...payload,numbers})).statusCode,400);
  assert.equal((await post(progress,{...payload,memo:'not allowed'})).statusCode,400);
  const file=await post(progress,payload);
  assert.equal(file.statusCode,200,file.body);
  assert.equal(file.headers['cache-control'],'no-store');assert.match(String(file.headers['content-disposition']),/attachment/);
  const packet=file.json<{format:string;question:string;materials:Array<{url:string}>}>();
  assert.equal(packet.format,'agidawn-research-v1');assert.equal(packet.question,question);
  assert.equal(packet.materials.length,1);
  assert.deepEqual(verify(packet,[{number:selected.number,quote:'restores the log'}]),
    {materials:1,incoming:1,distinctQuotes:1,verified:1});
  assert.throws(()=>verify(packet,[{number:1,quote:'restores the log'}]),/找不到/);
  assert.throws(()=>verify(packet,[{number:selected.number,quote:'restores all files'}]),/找不到/);
  assert.throws(()=>verify({...packet,memo:'private research memo'}),/格式有误/);
  assert.throws(()=>verify({...packet,materials:[{...packet.materials[0],url:'file:///private'}]}),/格式有误/);
  assert.match(packet.materials[0].url,/\/admin\/reader\/snapshots\/.+#research-block-0/);
  assert.doesNotMatch(file.body,/privatenotematerial|private research memo|every step|one restart/);
  assert.equal((await app.inject({url,headers})).json().question.unread,2);
  await sql`UPDATE sources SET site_fulltext=false WHERE id=${sourceId}`;
  assert.equal((await post(progress,payload)).statusCode,409);
  assert.equal((await get()).json().materials.length,0);
  await sql`UPDATE sources SET site_fulltext=true WHERE id=${sourceId}`;
  await sql`UPDATE articles SET author='Other author' WHERE id=${latest}`;
  const changed=await get();
  assert.doesNotMatch(changed.body,/restores the log/);
  assert.equal(changed.json().unavailable,1);
  assert.equal((await post(progress,payload)).statusCode,409);
});
