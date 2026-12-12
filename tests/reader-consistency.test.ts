import './setup.ts';
import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {sql,closeDb} from '@agidawn/backend/db';
import {stopBoss} from '@agidawn/backend/jobs/queue';
import {installModules} from '@agidawn/backend/modules';
import {upsertMaterial} from '@agidawn/backend/content/materials';
import reader from '../modules/reader/server.ts';
import {savePosition} from '../modules/reader/positions.ts';
import {currentSnapshot} from '../modules/reader/archive/snapshots.ts';
import {indexResearch} from '../modules/reader/research/indexer.ts';
import {writeNote} from '../modules/reader/notes.ts';
import {checkReaderConsistency} from '../scripts/reader-consistency.ts';

installModules([reader]);
after(async()=>{await stopBoss();await closeDb();});
const command=()=>promisify(execFile)(process.execPath,['scripts/check-reader-consistency.ts']);

test('invalid database configuration never prints the connection string',async()=>{
  const env={...process.env,DATABASE_URL:'postgres://test:private-placeholder@127.0.0.1:invalid/reader_test'};
  await assert.rejects(promisify(execFile)(process.execPath,['scripts/check-reader-consistency.ts'],{env}),
    (error:Error&{code?:number;stderr?:string;stdout?:string})=>{
      assert.equal(error.code,1);
      assert.doesNotMatch((error.stderr??'')+(error.stdout??''),/private-placeholder|postgres:\/\//);
      assert.match(error.stderr!,/一致性检查未完成/);
      return true;
    });
});

test('inspect versions, positions, inbox and billing without writing or printing private evidence',async()=>{
  await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES ('monitor','Monitor','rss',true)`;
  const save=(text:string)=>upsertMaterial({sourceId:'monitor',title:'An example',via:'fetch',
    url:'https://example.org/monitor',bodyStatus:'ok',bodyHtml:'<h2>Heading</h2><p>'+text+'</p>',bodyText:text});
  const {articleId}=await save('old private source');
  const old=await currentSnapshot(articleId);
  await savePosition(old!.id,{expectedVersion:0,anchor:'sec-1',progress:0.5,offset:0.2});
  await save('different private source');
  const current=await currentSnapshot(articleId);
  assert.notEqual(current!.id,old!.id);
  await writeNote(articleId,{expectedVersion:0,text:'private note'},'tester');
  await indexResearch();
  const [receipt]=await sql`INSERT INTO receipts(logical_key,service,purpose,status,attempts,error)
    VALUES ('private-request','llm','translate_body','failed',1,'private problem') RETURNING id`;
  await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,status) VALUES (${receipt.id},1,'llm','received')`;
  const healthy=await checkReaderConsistency();
  assert.deepEqual(healthy.errors,[]);assert.deepEqual(healthy.review,[]);
  assert.equal(healthy.usage.find(row=>row.service==='llm')!.attempts24h,1);
  assert.equal(healthy.queueAvailable,true);
  const [question]=await sql`INSERT INTO reader_questions(question) VALUES ('private topic') RETURNING id`;
  await sql`INSERT INTO reader_question_inbox(question_id,snapshot_id,passage) VALUES (${question.id},${current!.id},0)`;
  await sql`UPDATE receipts SET status='unknown' WHERE id=${receipt.id}`;
  await sql`UPDATE receipt_attempts SET status='unknown' WHERE receipt_id=${receipt.id}`;
  await sql`UPDATE reader_translations SET status='translated',body_html='<p>private draft</p>',complete=true,
    body_revision=0 WHERE article_id=${articleId}`;
  await sql`DELETE FROM publication_reading WHERE article_id=${articleId}`;
  await sql`UPDATE pgboss.job SET state='active',started_on=now()-interval '1 day' WHERE name='reader.archive'`;
  const stale=JSON.parse((await command()).stdout);
  assert.deepEqual(stale.errors,[]);
  assert.deepEqual(stale.review.map((row:{code:string})=>row.code).sort(),
    ['job-expired','reading-projection','receipt-unknown','translation-revision']);
  await sql`UPDATE sources SET site_fulltext=false WHERE id='monitor'`;
  await sql`UPDATE reader_positions SET snapshot_id=${current!.id} WHERE article_id=${articleId}`;
  await sql`UPDATE reader_question_inbox SET passage=900 WHERE question_id=${question.id}`;
  await sql`UPDATE reader_research_index SET vectors=decode('aa','hex') WHERE document_key=${'archive:'+current!.id}`;
  await sql`UPDATE reader_research_index SET fingerprint='invalid' WHERE document_key=${'note:'+articleId}`;
  await sql`UPDATE receipts SET attempts=2 WHERE id=${receipt.id}`;
  await sql`UPDATE reader_translations SET body_html=NULL WHERE article_id=${articleId}`;
  const broken=await checkReaderConsistency();
  assert.deepEqual(broken.errors.map(row=>row.code).sort(),
    ['position','private-index','receipt-attempt','research-index','research-passage','translation-shape']);
  assert.ok(!broken.review.some(row=>row.code==='reading-projection'));
  assert.doesNotMatch(JSON.stringify(broken),/private |private-request|https?:|<p>/);
  await assert.rejects(command(),(error:Error&{code?:number;stdout?:string})=>{
    assert.equal(error.code,2);
    assert.deepEqual(JSON.parse(error.stdout!),broken);
    return true;
  });
  const [untouched]=await sql`SELECT attempts,status FROM receipts WHERE id=${receipt.id}`;
  assert.equal(untouched.attempts,2);
  assert.equal(untouched.status,'unknown');
});
