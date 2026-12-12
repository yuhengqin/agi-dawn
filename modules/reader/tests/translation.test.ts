import '../../../tests/setup.ts';
import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {createServer} from 'node:http';
import {config} from '@agidawn/backend/config';
import {stub,gate,tag,disconnect} from '../../../tests/setup.ts';
import {sql,closeDb} from '@agidawn/backend/db';
import {upsertMaterial} from '@agidawn/backend/content/materials';
import {publishArticle} from '@agidawn/backend/publication/publish';
import {installModules} from '@agidawn/backend/modules';
import {recordRun,stopBoss} from '@agidawn/backend/jobs/queue';
import {paidRequest,releaseUnknownReceipt,ReceiptUnknownError} from '@agidawn/backend/providers/receipts';
import {autoReleaseUnknownReceipts} from '@agidawn/backend/operations/recover';
import {buildApp} from '../../../apps/api/src/app.ts';
import reader from '../server.ts';
import {metadataSystem,requestTranslation} from '../translation/model.ts';
import {translatePending} from '../translation/index.ts';
import {translateMetadataPending} from '../translation/metadata.ts';

let hold:ReturnType<typeof gate>|null=null,asked=gate(),invalidAnswers=false,onAnswer:(()=>void)|null=null,addedMarkup=false,lastPrompt='';
let lastInput:{segments:string[];retryReasons?:string[];drafts?:string[];context?:{outline:string[];terms:Record<string,string>}};
const provider=await stub((_hit,req)=>{
  const body=JSON.parse(req.body);
  lastPrompt=body.messages[0].content;
  lastInput=JSON.parse(body.messages[1].content);
  const {segments}=lastInput;
  if(body.model==='review-fixture'){
    assert.match(lastPrompt,/独立校对/);assert.equal(lastInput.drafts?.length,segments.length);
    return {id:'reviewed',choices:[{message:{content:JSON.stringify({t:lastInput.drafts!.map(text=>text.replace('中文译文：','校对后译文：'))})}}]};
  }
  assert.equal(body.model,'translation-fixture');
  asked.open();
  const reply=()=>{onAnswer?.();return {id:'translation-fixture',choices:[{message:{content:JSON.stringify({t:invalidAnswers?[]:segments.map(s=>s.includes('never keeps')?'丢失了链接。':addedMarkup?'<a id="L0">中文译文：</a>'+s:'中文译文：'+s)})}}]};};
  return hold?hold.promise.then(reply):reply();
});
process.env.MODEL_CALLS_ENABLED='true';
process.env.LLM_MODEL='translation-fixture';
process.env.LLM_BASE_URL=provider.url+'/v1';
process.env.LLM_API_KEY='local-test-key';
config.allowPrivateNetworkFetch=true;
const app=await buildApp(),source='translate-'+tag();
installModules([reader]);
before(async()=>{
  await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES(${source},'Translation fixture','rss',true)`;
  await sql`INSERT INTO budgets(service,per_minute,per_hour,per_day) VALUES('llm',1000,1000,1000) ON CONFLICT(service) DO UPDATE SET per_minute=1000,per_hour=1000,per_day=1000`;
});
after(async()=>{await app.close();await provider.close();await stopBoss();await closeDb();});
const input=(html='<h2>Original section</h2><p>The model is available.</p>')=>({sourceId:source,url:'https://example.org/'+tag(),title:'Original article',bodyHtml:html,bodyText:html.replace(/<[^>]+>/g,' '),bodyStatus:'ok' as const,via:'fetch' as const,language:'en'});
async function run(){await translatePending();}
async function runAll(){const schedule=reader.schedules?.find(s=>s.name==='reader.translate');assert.ok(schedule,'reader provides automatic translation work');await schedule.run();}
async function detail(id:string){return (await app.inject('/api/site/items/'+id)).json();}

test('only newly collected foreign bodies translate, without model calls on page reads or old republication',async()=>{
  installModules([]);const old=await upsertMaterial(input());installModules([reader]);await publishArticle(old.articleId);
  const fresh=await upsertMaterial(input()),chinese=await upsertMaterial({...input('<p>这是已经用中文写好的文章。</p>'),language:'zh'});
  assert.ok((await detail(fresh.articleId)).body?.language !== 'translation');const before=provider.hits();
  await run();
  assert.equal(provider.hits(),before+1);
  const item=await detail(fresh.articleId);assert.equal(item.body?.language,'translation');assert.match(item.body.html,/中文译文/);
  assert.deepEqual(item.body.parallel,[{block:0,original:'Original section'},{block:1,original:'The model is available.'}]);
  assert.equal('bodyHtml' in item,false);assert.equal('translation' in item,false);
  const [reading]=await sql`SELECT translated_text,metrics FROM publication_reading WHERE article_id=${fresh.articleId}`;
  assert.match(reading!.translated_text,/中文译文/);
  assert.equal(reading!.metrics.readingMinutes,item.body.readingMinutes);
  assert.equal(item.body.complete,true);assert.match(item.body.outline[0].text,/中文译文/);
  assert.ok((await detail(old.articleId)).body?.language !== 'translation');assert.ok((await detail(chinese.articleId)).body?.language !== 'translation');
  const calls=provider.hits();await run();await detail(fresh.articleId);assert.equal(provider.hits(),calls);
});

test('delayed bodies are eligible; code, images and link destinations survive translation',async()=>{
  const material=input('<h2>Technical section</h2><p>Read <a href="https://example.org/docs">the docs</a>, run <code>npm test</code>.<img src="https://example.org/diagram.png" alt="Diagram"></p><pre data-code-kind="prompt" data-language="text"><code>const x = 1;</code></pre>');
  const pending=await upsertMaterial({...material,bodyHtml:undefined,bodyText:undefined,bodyStatus:'pending'});
  await run();assert.ok((await detail(pending.articleId)).body?.language !== 'translation');
  await upsertMaterial(material);await run();
  const item=await detail(pending.articleId);assert.match(item.body.html,/href="https:\/\/example.org\/docs"/);assert.match(item.body.html,/<code>npm test<\/code>/);assert.match(item.body.html,/const x = 1;/);
  const [stored]=await sql`SELECT body_html FROM reader_translations WHERE article_id=${pending.articleId}`;assert.match(stored!.body_html,/src="https:\/\/example.org\/diagram.png"/);
  assert.match(stored!.body_html,/data-code-kind="prompt"/);assert.match(stored!.body_html,/data-language="text"/);
});

test('English bodies with generated Chinese notices or Chinese product names still translate without a declared language',async()=>{
  for(const html of [
    '<p>People often ask me about open-source models.</p><p data-reader-embed="true"><a href="https://example.org/video">互动内容请访问原文查看。</a></p>',
    '<p>Read.</p><figure data-reader-figure-status="missing"><p><a href="https://example.org/figure">此图未保存，查看原文</a></p></figure>',
    '<p>Read.</p><svg viewBox="0 0 10 10"><foreignObject><p>Interactive drawing</p></foreignObject></svg>',
    '<p>What 通义千问 teaches us about building better coding agents.</p>',
  ]){
    const {articleId}=await upsertMaterial({...input(html),language:undefined});
    assert.equal((await detail(articleId)).body?.contentLanguage,null);
    await run();
    const item=await detail(articleId);
    assert.equal(item.body?.language,'translation');
    assert.equal(item.body.complete,true);
  }
});

test('Chinese prose remains untranslated when its protected code contains much more English text',async()=>{
  const html='<p>这是中文技术文章，代码保持原样，无需翻译正文。</p><pre><code>'+('const example = "English code stays unchanged";\n'.repeat(20))+'</code></pre>';
  const {articleId}=await upsertMaterial({...input(html),language:undefined});
  assert.equal((await detail(articleId)).body?.contentLanguage,'zh');
  const calls=provider.hits();await run();
  assert.equal(provider.hits(),calls);
  const shown=await detail(articleId);assert.equal(shown.body?.language,'original');assert.equal(shown.body?.contentLanguage,'zh');
  const [state]=await sql`SELECT status FROM reader_translations WHERE article_id=${articleId}`;
  assert.equal(state!.status,'skipped');
});

test('missing protected content is retried once, then retained as original and labelled partial',async()=>{
  const {articleId}=await upsertMaterial(input('<p>A good paragraph.</p><p>This never keeps <a href="https://example.org/safe">the link</a>.</p>'));
  const before=provider.hits();
  await run();const item=await detail(articleId);
  assert.equal(provider.hits()-before,2);
  assert.equal(lastInput.segments.length,1);
  assert.match(lastInput.retryReasons?.[0]??'',/缺少.*L0|L0.*缺失/);
  assert.equal(item.body.complete,false);assert.match(item.body.html,/中文译文/);assert.match(item.body.html,/This never keeps/);
  assert.deepEqual(item.body.parallel,[{block:0,original:'A good paragraph.'}]);
  const sent=provider.hits();
  await sql`UPDATE reader_translations SET status='pending',body_html=NULL WHERE article_id=${articleId}`;
  await run();
  assert.equal(provider.hits(),sent,'both the first answer and its corrective answer replay from their receipts');
  assert.equal((await detail(articleId)).body.html,item.body.html);
});

test('switches and missing or stopped budgets leave work pending without sending or consuming attempts',async()=>{
  const {articleId}=await upsertMaterial(input());const before=provider.hits();
  process.env.MODEL_CALLS_ENABLED='false';await run();assert.equal(provider.hits(),before);process.env.MODEL_CALLS_ENABLED='true';
  await sql`DELETE FROM budgets WHERE service='llm'`;await run();assert.equal(provider.hits(),before);
  await sql`INSERT INTO budgets(service,per_minute,per_hour,per_day) VALUES('llm',0,0,0)`;await run();assert.equal(provider.hits(),before);
  assert.equal((await sql`SELECT attempts FROM reader_translations WHERE article_id=${articleId}`)[0]!.attempts,0);
  await sql`UPDATE budgets SET per_minute=1000,per_hour=1000,per_day=1000 WHERE service='llm'`;await run();assert.ok((await detail(articleId)).body?.language === 'translation');
});

test('saved paid answers repair business storage without a second request and licence withdrawal hides the result',async()=>{
  const {articleId}=await upsertMaterial(input());await run();const before=provider.hits();
  await sql`UPDATE reader_translations SET status='pending',body_html=NULL WHERE article_id=${articleId}`;await run();assert.equal(provider.hits(),before);assert.ok((await detail(articleId)).body?.language === 'translation');
  await sql`UPDATE sources SET site_fulltext=false WHERE id=${source}`;
  try{const item=await detail(articleId);assert.equal(item.body,null);}finally{await sql`UPDATE sources SET site_fulltext=true WHERE id=${source}`;}
});

test('a stale publication source cannot authorize a body translation',async()=>{
  const {articleId}=await upsertMaterial(input());
  const other='other-'+tag();
  await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES(${other},'Other source','rss',true)`;
  await sql`UPDATE publications SET source_id=${other} WHERE article_id=${articleId}`;
  const before=provider.hits();
  await run();
  assert.equal(provider.hits(),before);
  const [row]=await sql`SELECT status,attempts FROM reader_translations WHERE article_id=${articleId}`;
  assert.deepEqual({...row},{status:'pending',attempts:0});
  await publishArticle(articleId);
  await run();
  assert.equal(provider.hits(),before+1);
});

test('a source revised while the model answers never displays the previous body translation',async()=>{
  const material=input('<h2>Before revision</h2><p>The original price is ten.</p>'),{articleId}=await upsertMaterial(material);
  hold=gate();asked=gate();const active=run();await asked.promise;
  const revised={...material,bodyHtml:'<h2>After revision</h2><p>The new price is twenty.</p>',bodyText:'After revision The new price is twenty.'};
  try{
    await upsertMaterial(revised);assert.ok((await detail(articleId)).body?.language !== 'translation');
  }finally{const release=hold;hold=null;release.open(undefined);}
  await active;assert.ok((await detail(articleId)).body?.language !== 'translation');
  assert.equal((await sql`SELECT status FROM receipts WHERE subject=${'article:'+articleId+'@1'} AND purpose='translate_body'`)[0]?.status,'completed');
  await run();assert.match((await detail(articleId)).body.html,/new price is twenty/);
  assert.deepEqual(lastInput.context?.outline,['After revision']);
  assert.doesNotMatch(JSON.stringify(lastInput.context),/Before revision|price is ten/);
});

for(const [stage,batches,inFlight,review] of [
  ['before review',1,1,true], ['between drafts',3,2,false], ['between reviews',2,3,true],
] as const)test('a revision '+stage+' settles only the old answers already received',async()=>{
  const body=Array.from({length:batches},(_,i)=>'<p>Part '+i+'. '+'long original sentence. '.repeat(95)+'</p>').join('');
  const material=input(body),{articleId}=await upsertMaterial(material);
  const subject='article:'+articleId+'@1';
  const previous=process.env.LLM_BASE_URL;
  const asked=gate(),finish=gate();
  const local=await stub(async(hit,req)=>{
    if(hit===inFlight){asked.open();await finish.promise;}
    const {segments}=JSON.parse(JSON.parse(req.body).messages[1].content);
    return {choices:[{message:{content:JSON.stringify({t:segments.map((s:string)=>s.includes('Replacement')?'新版本译文。':'旧版译文 '+s.match(/Part (\d+)/)?.[1])})}}]};
  });
  process.env.LLM_BASE_URL=local.url+'/v1';
  if(review)process.env.LLM_REVIEW_MODEL='review-fixture';
  const work=run();
  try{
    await asked.promise;
    for(const status of ['pending','unknown','failed']){
      await sql`INSERT INTO receipts(logical_key,service,purpose,subject,status,attempts)
        VALUES(${tag()},'llm','translate_body',${subject},${status},1)`;
    }
    await upsertMaterial({...material,bodyHtml:'<p>Replacement text.</p>',bodyText:'Replacement text.'});
    finish.open();await work;
    assert.equal(local.hits(),inFlight);
    assert.equal((await detail(articleId)).body.language,'original');
    await run();
    assert.equal(local.hits(),inFlight+(review?2:1));
    assert.match((await detail(articleId)).body.html,/新版本译文/);
    const old=await sql`SELECT status,completed_at FROM receipts WHERE subject=${subject} ORDER BY id`;
    assert.deepEqual(old.map(r=>r.status),[...Array(inFlight).fill('completed'),'pending','unknown','failed']);
    assert.ok(old.every(r=>!!r.completed_at===(r.status==='completed')));
  }finally{
    finish.open();await work;delete process.env.LLM_REVIEW_MODEL;process.env.LLM_BASE_URL=previous;await local.close();
  }
});

test('replacing a body after a budget pause retires its saved draft without waiting for another worker',async()=>{
  const material=input('<p>'+'first paragraph. '.repeat(150)+'</p><p>'+'second paragraph. '.repeat(130)+'</p>');
  const {articleId}=await upsertMaterial(material);
  const subject='article:'+articleId+'@1';
  const status=async()=>(await sql`SELECT status FROM receipts WHERE subject=${subject}`).map(row=>row.status);
  const previous=process.env.LLM_BASE_URL;
  const local=await stub(async()=>{
    await sql`UPDATE budgets SET per_minute=0 WHERE service='llm'`;
    return {choices:[{message:{content:JSON.stringify({t:['已收到第一段。']})}}]};
  });
  process.env.LLM_BASE_URL=local.url+'/v1';
  try{
    await run();assert.deepEqual(await status(),['received']);
    await upsertMaterial({...material,bodyHtml:'<p>Rewritten text.</p>',bodyText:'Rewritten text.'});
    assert.deepEqual(await status(),['completed']);
  }finally{
    process.env.LLM_BASE_URL=previous;await local.close();
    await sql`UPDATE budgets SET per_minute=1000 WHERE service='llm'`;
    await run();
  }
});

test('parallel reading omits mismatched structures and stale translations',async()=>{
  const {articleId}=await upsertMaterial(input('<p>First block.</p><p>Second block.</p>'));
  await run();
  await sql`UPDATE reader_translations SET body_html='<p>只有一段。</p>' WHERE article_id=${articleId}`;
  assert.equal((await detail(articleId)).body.parallel,undefined);
  await sql`UPDATE reader_translations SET body_html='<h2>不同的结构</h2><p>不能错位。</p>' WHERE article_id=${articleId}`;
  assert.equal((await detail(articleId)).body.parallel,undefined);
  await sql`UPDATE reader_translations SET source_html='wrong revision' WHERE article_id=${articleId}`;
  const item=await detail(articleId);
  assert.equal(item.body.language,'original');assert.equal(item.body.parallel,undefined);
});

test('nested list and quotation text outside child paragraphs is included before declaring a complete translation',async()=>{
  const {articleId}=await upsertMaterial(input('<ul><li>Parent explanation<ul><li>Child detail</li></ul>Trailing explanation</li></ul><blockquote>Quoted introduction<p>Quoted paragraph</p>Quoted conclusion</blockquote>'));
  await run();const item=await detail(articleId);
  assert.match(item.body.html,/中文译文：Parent explanation/);
  assert.match(item.body.html,/中文译文：Trailing explanation/);
  assert.match(item.body.html,/中文译文：Quoted introduction/);
  assert.match(item.body.html,/中文译文：Quoted conclusion/);
  assert.equal(item.body.complete,true);
});

test('an unknown paid receipt waits without another request until the existing recovery mechanism releases it',async()=>{
  const {articleId}=await upsertMaterial(input());await run();
  const [receipt]=await sql`SELECT id FROM receipts WHERE purpose='translate_body' AND subject=${'article:'+articleId+'@1'}`;assert.ok(receipt);
  await sql`UPDATE receipts SET status='unknown' WHERE id=${receipt.id}`;
  await sql`UPDATE reader_translations SET status='pending',body_html=NULL WHERE article_id=${articleId}`;
  const before=provider.hits();await run();assert.equal(provider.hits(),before);
  assert.equal((await sql`SELECT attempts FROM reader_translations WHERE article_id=${articleId}`)[0]!.attempts,0);
  await sql.begin(tx=>releaseUnknownReceipt(tx,Number(receipt.id),'confirmed local test release'));
  await run();assert.equal(provider.hits(),before+1);assert.ok((await detail(articleId)).body?.language === 'translation');
});

test('a budget stop between batches resumes from saved answers without paying for the first batch twice',async()=>{
  const html=Array.from({length:8},(_,i)=>'<p>Section '+i+' '+('A long technical explanation. '.repeat(60))+'</p>').join('');
  const {articleId}=await upsertMaterial(input(html)),[count]=await sql`SELECT count(*)::int AS n FROM receipt_attempts WHERE service='llm' AND origin='live' AND started_at>now()-interval '1 minute'`;
  await sql`UPDATE budgets SET per_minute=${Number(count!.n)+1} WHERE service='llm'`;
  const before=provider.hits();
  try{await run();assert.equal(provider.hits(),before+1);assert.ok((await detail(articleId)).body?.language !== 'translation');}
  finally{await sql`UPDATE budgets SET per_minute=1000 WHERE service='llm'`;}
  const [saved]=await sql`SELECT id FROM receipts WHERE purpose='translate_body' AND subject=${'article:'+articleId+'@1'}`;
  await run();assert.ok((await detail(articleId)).body?.language === 'translation');assert.equal((await sql`SELECT attempts FROM receipts WHERE id=${saved!.id}`)[0]!.attempts,1);
});

test('pre-context receipts replay without new charges, even after changing the prompt format',async()=>{
  const {articleId}=await upsertMaterial(input('<p>Previously accepted wording.</p>'));
  const legacy=await requestTranslation(articleId,1,['Previously accepted wording.']);
  const calls=provider.hits();
  await run();
  assert.equal(provider.hits(),calls);
  assert.equal((await sql`SELECT status FROM receipts WHERE id=${legacy.receiptId}`)[0]?.status,'completed');
  assert.match((await detail(articleId)).body.html,/中文译文/);
});

test('a heading and two paragraphs keep their own slots and explicit model token units',async()=>{
  const {articleId}=await upsertMaterial(input('<h2>Agent harness</h2>'+
    '<p>The agent harness does not call the model if the budget is exhausted.</p>'+
    '<p>The service charges $3 per million input tokens.</p><pre><code>price = 3</code></pre>'));
  await run();
  assert.equal(lastInput.segments.length,3);
  assert.match(lastPrompt,/3 个片段.*3 个字符串/);
  assert.equal(lastInput.context?.terms['input tokens'],'输入 token');
  assert.ok(!('output tokens' in lastInput.context!.terms));
  assert.doesNotMatch(JSON.stringify(lastInput),/price = 3/);
  assert.ok((await detail(articleId)).body.complete);
  await upsertMaterial(input('<p>Authenticate with the input token in your OAuth session.</p>'));
  await run();
  assert.deepEqual(lastInput.context?.terms,{});
});

test('an interrupted first generation context and its review replay with no new charge',async()=>{
  const {articleId}=await upsertMaterial(input('<h2>Prompt caching</h2><p>Keep the context window small.</p>'));
  const parts=['Prompt caching','Keep the context window small.'];
  const context={opening:parts[1]!,outline:[parts[0]!],terms:{'context window':'上下文窗口','prompt caching':'提示词缓存'}};
  process.env.LLM_REVIEW_MODEL='review-fixture';
  try{
    const draft=await requestTranslation(articleId,1,parts,undefined,'translate_body',context);
    const review=await requestTranslation(articleId,1,parts,undefined,'review_body',context,draft.t!);
    const before=provider.hits();
    await run();
    assert.equal(provider.hits(),before);
    assert.match((await detail(articleId)).body.html,/校对后译文/);
    const rows=await sql`SELECT status FROM receipts WHERE id IN (${draft.receiptId},${review.receiptId})`;
    assert.deepEqual(rows.map(row=>row.status),['completed','completed']);
  }finally{delete process.env.LLM_REVIEW_MODEL;}
});

test('pre-count v2 receipts preserve both drafts and reviews before and after token glossary expansion',async()=>{
  // Captured from 79ed559 with these exact article IDs, local base, model names and draft text.
  const samples=[
    ['legacy-window','Keep the context window small.','保持较小的上下文窗口。','校对后保持较小的上下文窗口。',
      '7e6a86910474b77701e7af38c60b10c573a0c466670bc68467f6aebbd37a7706','4fb46f0497b90c3bc76d84373b2442e29a7413b9eee34165b50a70da4cee0fe6'],
    ['legacy-token','We charge for input tokens.','输入 token 要计费。','按输入 token 计费。',
      'fd501b4d55ce58a852dd18e53b7253627ca4e110881035d09ad4acdc13149720','ddfcd4b51ab30332a69d4b3d2c0ba2dc56d9430bfb57c392ed1ed7f619051dd1'],
    ['legacy-price','Input costs $3 per million tokens.','输入 token 每百万收费 3 美元。','每百万输入 token 收取 3 美元。',
      '13f7142f2d23c33872f930d998fd16533f949e53152dedc7dbc39576aeb978d0','bd6d4cb909e3a3ca3d6819496cd98fd65093d5e036910e4369db864e9ccf5bc7'],
  ] as const;
  const base=process.env.LLM_BASE_URL;
  process.env.LLM_BASE_URL='http://127.0.0.1:1/v1';
  process.env.LLM_REVIEW_MODEL='review-fixture';
  const ids:number[]=[];
  try{
    // No new charge can pass the budget, but a saved response can be replayed.
    await sql`UPDATE budgets SET per_minute=0 WHERE service='llm'`;
    for(const [id,text,draft,review,initial,checked] of samples){
      await upsertMaterial({...input('<p>'+text+'</p>'),id});
      for(const [purpose,model,answer,hash] of [
        ['translate_body','translation-fixture',draft,initial],['review_body','review-fixture',review,checked],
      ] as const){
        const response={choices:[{message:{content:JSON.stringify({t:[answer]})}}]};
        const [row]=await sql`INSERT INTO receipts(logical_key,service,purpose,subject,model,request,status,attempts,response)
          VALUES(${'llm:'+purpose+':'+model+':'+hash+':0'},'llm',${purpose},${'article:'+id+'@1'},${model},
            '{"contextVersion":2}','received',1,${sql.json(response)}) RETURNING id`;
        ids.push(row!.id);
      }
    }
    const blocked=[ids[0]!,ids[3]!,ids[5]!];
    for(const status of ['pending','unknown']){
      await sql`UPDATE receipts SET status=${status} WHERE id IN ${sql(blocked)}`;
      assert.equal((await translatePending()).done,0);
      await sql`UPDATE receipts SET status='received' WHERE id IN ${sql(blocked)}`;
    }
    assert.equal((await translatePending()).done,samples.length);
    for(const [id,,,review] of samples)assert.equal((await detail(id)).body.html,'<p>'+review+'</p>');
    const rows=await sql`SELECT status,attempts FROM receipts WHERE id IN ${sql(ids)}`;
    assert.ok(rows.length===ids.length&&rows.every(r=>r.status==='completed'&&r.attempts===1));
  }finally{
    await sql`UPDATE budgets SET per_minute=1000 WHERE service='llm'`;
    process.env.LLM_BASE_URL=base;delete process.env.LLM_REVIEW_MODEL;
  }
});

for(const purpose of ['translate_body','review_body'] as const)test('cross-version '+purpose+' permits only one automatic release',async()=>{
  const text='Keep the context window small.';
  const {articleId}=await upsertMaterial(input('<p>'+text+'</p>'));
  const subject='article:'+articleId+'@1',review=purpose==='review_body';
  let attempts=0,allow=false;
  const local=await stub((_hit,req)=>{
    const isReview=JSON.parse(req.body).model==='review-fixture';
    if(isReview===review){
      attempts++;
      if(!allow)return disconnect;
    }
    return {choices:[{message:{content:JSON.stringify({t:[isReview?'校对后保持较小的上下文窗口。':'保持较小的上下文窗口。']})}}]};
  });
  const before=process.env.LLM_BASE_URL;
  process.env.LLM_BASE_URL=local.url+'/v1';
  if(review)process.env.LLM_REVIEW_MODEL='review-fixture';
  const release=async()=>{
    await sql`UPDATE receipts SET updated_at=now()-interval '31 minutes' WHERE subject=${subject} AND purpose=${purpose} AND status='unknown'`;
    return (await autoReleaseUnknownReceipts()).released;
  };
  try{
    const context={opening:text,outline:[],terms:{'context window':'上下文窗口'}};
    const oldDraft=()=>requestTranslation(articleId,1,[text],undefined,'translate_body',context);
    if(review){
      const draft=await oldDraft();
      await assert.rejects(requestTranslation(articleId,1,[text],undefined,'review_body',context,draft.t!),ReceiptUnknownError);
    }else await assert.rejects(oldDraft(),ReceiptUnknownError);
    assert.equal(attempts,1);
    assert.equal(await release(),1);
    await run();
    assert.equal(attempts,2);
    assert.equal(await release(),0);
    await run();
    assert.equal(attempts,2);
    const rows=await sql`SELECT id,status,attempts FROM receipts WHERE purpose=${purpose} AND subject=${subject}`;
    assert.deepEqual(rows.map(row=>[row.status,row.attempts]),[['unknown',2]]);
    assert.equal((await detail(articleId)).body.language,'original');
    await sql.begin(tx=>releaseUnknownReceipt(tx,rows[0]!.id,'reviewed local test failure'));
    allow=true;
    await run();
    assert.equal(attempts,3);
    assert.equal((await detail(articleId)).body.language,'translation');
  }finally{
    process.env.LLM_BASE_URL=before;delete process.env.LLM_REVIEW_MODEL;
    await local.close();
  }
});

test('review gets grounded checks, respects a late withdrawal and reuses both answers after permission returns',async()=>{
  const previous=process.env.LLM_BASE_URL;
  const reached=gate(),release=gate();
  const calls:Array<{model:string;input:{context:{checks?:Array<{kind:string;segment:number;source:string}>}}}>=[];
  const local=await stub((_hit,req)=>{
    const {model,messages}=JSON.parse(req.body);
    calls.push({model,input:JSON.parse(messages[1].content)});
    const reply=(text:string)=>({choices:[{message:{content:JSON.stringify({t:[text]})}}]});
    if(model==='review-fixture'){
      reached.open();
      return release.promise.then(()=>reply('客户端调用服务器。'));
    }
    return reply('服务器调用客户端。');
  });
  const {articleId}=await upsertMaterial(input('<p>The client calls the server.</p>'));
  process.env.LLM_BASE_URL=local.url+'/v1';
  process.env.LLM_REVIEW_MODEL='review-fixture';
  const work=run();
  try{
    await reached.promise;
    await sql`UPDATE sources SET site_fulltext=false WHERE id=${source}`;
    release.open();
    await work;
    assert.deepEqual(calls.map(call=>call.model),['translation-fixture','review-fixture']);
    assert.equal(calls[0]!.input.context.checks,undefined);
    const [check]=calls[1]!.input.context.checks!;
    assert.equal(check!.kind,'subject');assert.equal(check!.segment,1);assert.match(check!.source,/client calls the server/);
    assert.equal((await detail(articleId)).body,null);
    assert.equal((await sql`SELECT status FROM reader_translations WHERE article_id=${articleId}`)[0]?.status,'pending');
    await sql`UPDATE sources SET site_fulltext=true WHERE id=${source}`;
    await run();
    assert.equal(calls.length,2);
    assert.match((await detail(articleId)).body.html,/客户端调用服务器/);
    const [row]=await sql`SELECT request FROM receipts WHERE subject=${'article:'+articleId+'@1'} AND purpose='review_body'`;
    assert.deepEqual(row!.request.checks,[{kind:'subject',segment:1}]);
    assert.doesNotMatch(JSON.stringify(row!.request),/client|server|客户端|服务器/);
  }finally{
    release.open();await work;
    process.env.LLM_BASE_URL=previous;delete process.env.LLM_REVIEW_MODEL;
    await sql`UPDATE sources SET site_fulltext=true WHERE id=${source}`;
    await local.close();
  }
});

test('the regular schedule reports remaining checks by revision without storing prose or paying for review',async()=>{
  const {articleId}=await upsertMaterial(input('<p>The model does not store prompts.</p>'));
  // This file supplies more than one batch of public titles. Only the body should reach the next stub.
  while((await translateMetadataPending()).done>0)continue;
  const schedule=reader.schedules?.find(s=>s.name==='reader.translate');assert.ok(schedule);
  const previous=process.env.LLM_BASE_URL;
  const local=await stub(()=>({choices:[{message:{content:JSON.stringify({t:['模型会保存提示词。']})}}]}));
  process.env.LLM_BASE_URL=local.url+'/v1';
  try{
    await recordRun(schedule.name,schedule.run);
    assert.equal(local.hits(),1);
    const [row]=await sql`SELECT detail FROM job_runs WHERE job='reader.translate' ORDER BY id DESC LIMIT 1`;
    assert.deepEqual(row!.detail.body.checks,[{articleId,revision:1,total:1,items:[{segment:1,kind:'negation'}]}]);
    assert.doesNotMatch(JSON.stringify(row!.detail),/prompts|提示词/);
    const body=(await detail(articleId)).body;
    assert.equal(body.complete,true);assert.equal(body.checks,undefined);
  }finally{process.env.LLM_BASE_URL=previous;await local.close();}
});

test('a failed review leaves the original readable and reuses the paid draft when the reviewer recovers',async()=>{
  const {articleId}=await upsertMaterial(input('<p>It costs $3.</p>'));
  const previous=process.env.LLM_BASE_URL;
  const calls:string[]=[];
  const local=await stub((hit,req)=>{
    calls.push(JSON.parse(req.body).model);
    return {choices:[{message:{content:JSON.stringify({t:[hit===2?'费用为 30 美元。':'费用为 3 美元。']})}}]};
  });
  process.env.LLM_BASE_URL=local.url+'/v1';process.env.LLM_REVIEW_MODEL='review-fixture';
  try{
    await run();
    const item=await detail(articleId);
    assert.equal(item.body.language,'original');assert.match(item.body.html,/It costs \$3/);
    const rows=await sql`SELECT purpose,status FROM receipts WHERE subject=${'article:'+articleId+'@1'} ORDER BY id`;
    assert.deepEqual(rows.map(row=>[row.purpose,row.status]),[['translate_body','received'],['review_body','failed']]);
    await run();
    assert.deepEqual(calls,['translation-fixture','review-fixture','review-fixture']);
    assert.match((await detail(articleId)).body.html,/费用为 3 美元/);
  }finally{
    process.env.LLM_BASE_URL=previous;delete process.env.LLM_REVIEW_MODEL;await local.close();
  }
});

test('the optional independent review uses its own receipt, preserves shielding and observes unresolved bills',async()=>{
  const {articleId}=await upsertMaterial(input('<h2>Prompt caching</h2><p>Use <code>protected_sample</code>.</p>'));
  const subject='article:'+articleId+'@1';
  const before=provider.hits();
  process.env.LLM_REVIEW_MODEL='review-fixture';
  try{
    await run();assert.equal(provider.hits(),before+2);
    assert.deepEqual(lastInput.context?.outline,['Prompt caching']);
    assert.equal(lastInput.context?.terms['prompt caching'],'提示词缓存');
    assert.doesNotMatch(JSON.stringify(lastInput),/protected_sample/);
    assert.match((await detail(articleId)).body.html,/校对后译文/);
    const rows=await sql`SELECT id,purpose,status,model,request FROM receipts WHERE subject=${subject} ORDER BY id`;
    assert.deepEqual(rows.map(r=>[r.purpose,r.status,r.model]),[
      ['translate_body','completed','translation-fixture'],['review_body','completed','review-fixture']]);
    assert.doesNotMatch(JSON.stringify(rows),/Prompt caching|protected_sample|中文译文/);
    await sql`UPDATE reader_translations SET status='pending',body_html=NULL WHERE article_id=${articleId}`;
    await run();assert.equal(provider.hits(),before+2);
    await sql`UPDATE reader_translations SET status='pending',body_html=NULL WHERE article_id=${articleId}`;
    await sql`UPDATE receipts SET status='unknown' WHERE id=${rows[1]!.id}`;
    process.env.LLM_REVIEW_MODEL='different-reviewer';
    await run();assert.equal(provider.hits(),before+2);
    delete process.env.LLM_REVIEW_MODEL;await run();
    assert.equal((await sql`SELECT status FROM reader_translations WHERE article_id=${articleId}`)[0]?.status,'pending');
    process.env.LLM_REVIEW_MODEL='review-fixture';
    await sql.begin(tx=>releaseUnknownReceipt(tx,Number(rows[1]!.id),'confirmed local review release'));
    await run();assert.equal(provider.hits(),before+3);
    assert.match((await detail(articleId)).body.html,/校对后译文/);
  }finally{delete process.env.LLM_REVIEW_MODEL;}
});

test('changing a model cannot bypass an unknown body charge',async()=>{
  const {articleId}=await upsertMaterial(input('<p>Unresolved payment.</p>'));
  await run();
  const [row]=await sql`UPDATE receipts SET status='unknown' WHERE subject=${'article:'+articleId+'@1'} RETURNING id`;
  await sql`UPDATE reader_translations SET status='pending',body_html=NULL WHERE article_id=${articleId}`;
  const before=provider.hits();
  process.env.LLM_MODEL='another-model';
  try{await run();assert.equal(provider.hits(),before);}
  finally{process.env.LLM_MODEL='translation-fixture';}
  await sql.begin(tx=>releaseUnknownReceipt(tx,Number(row!.id),'confirmed local release'));
  await run();assert.equal(provider.hits(),before+1);
});

test('revoking full text during the first request stops the independent review and keeps the first receipt',async()=>{
  const {articleId}=await upsertMaterial(input('<p>Review only when permitted.</p>'));
  const before=provider.hits();process.env.LLM_REVIEW_MODEL='review-fixture';
  hold=gate();asked=gate();const work=run();
  try{
    await asked.promise;
    await sql`UPDATE sources SET site_fulltext=false WHERE id=${source}`;
    const release=hold;hold=null;release.open(undefined);
    await work;assert.equal(provider.hits(),before+1);
    assert.equal((await detail(articleId)).body,null);
    assert.equal((await sql`SELECT status FROM reader_translations WHERE article_id=${articleId}`)[0]?.status,'pending');
    const receipts=()=>sql`SELECT status FROM receipts WHERE subject=${'article:'+articleId+'@1'} ORDER BY id`;
    assert.deepEqual((await receipts()).map(row=>row.status),['received']);
    await sql`UPDATE sources SET site_fulltext=true WHERE id=${source}`;
    await run();assert.equal(provider.hits(),before+2);
    assert.match((await detail(articleId)).body.html,/校对后译文/);
    assert.deepEqual((await receipts()).map(row=>row.status),['completed','completed']);
  }finally{
    hold?.open(undefined);hold=null;delete process.env.LLM_REVIEW_MODEL;
    await sql`UPDATE sources SET site_fulltext=true WHERE id=${source}`;
  }
});

test('model requests use the configured outbound proxy rather than attempting a direct connection',async()=>{
  let tunnels=0;const proxy=createServer();proxy.on('connect',(_request,socket)=>{tunnels++;socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');});
  await new Promise<void>(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  const previousProxy=config.egressProxyUrl,previousBase=process.env.LLM_BASE_URL;
  config.egressProxyUrl='http://127.0.0.1:'+(proxy.address() as {port:number}).port;process.env.LLM_BASE_URL='https://translation-provider.invalid/v1';
  try{await assert.rejects(requestTranslation('proxy-'+tag(),1,['A sentence.']));assert.ok(tunnels>0,'configured proxy must receive the model connection');}
  finally{config.egressProxyUrl=previousProxy;process.env.LLM_BASE_URL=previousBase;await new Promise<void>(resolve=>proxy.close(()=>resolve()));}
});

test('title and summary translate for summary-only articles without fetching or exposing a body',async()=>{
  const {articleId}=await upsertMaterial({...input(),title:'Metadata without full text',excerpt:'A short original summary.',bodyHtml:undefined,bodyText:undefined,bodyStatus:'pending'});
  await sql`UPDATE sources SET site_fulltext=false WHERE id=${source}`;
  try{
    await runAll();
    const item=await detail(articleId);
    assert.deepEqual(item.metadataTranslation,{title:'中文译文：Metadata without full text',summary:'中文译文：A short original summary.'});
    assert.equal(item.title,'Metadata without full text');assert.equal(item.summary,'A short original summary.');
    assert.equal(item.body,null);
    const list=(await app.inject('/api/site/articles?sourceId='+source)).json();
    assert.deepEqual(list.items.find((entry:{id:string})=>entry.id===articleId).metadataTranslation,item.metadataTranslation);
    const before=provider.hits();await detail(articleId);await app.inject('/api/site/articles');assert.equal(provider.hits(),before);
  }finally{await sql`UPDATE sources SET site_fulltext=true WHERE id=${source}`;}
});

test('metadata fills existing articles without retranslating saved bodies and preserves absent or Chinese fields',async()=>{
  const {articleId}=await upsertMaterial({...input(),title:'Saved body metadata',excerpt:undefined});await run();
  const [stored]=await sql`SELECT body_html FROM reader_translations WHERE article_id=${articleId}`;
  const [before]=await sql`SELECT count(*)::int AS n FROM receipts WHERE purpose='translate_body'`;
  await runAll();
  assert.deepEqual((await detail(articleId)).metadataTranslation,{title:'中文译文：Saved body metadata',summary:null});
  assert.equal((await sql`SELECT body_html FROM reader_translations WHERE article_id=${articleId}`)[0]!.body_html,stored!.body_html);
  assert.equal((await sql`SELECT count(*)::int AS n FROM receipts WHERE purpose='translate_body'`)[0]!.n,before!.n);
  installModules([]);const old=await upsertMaterial({...input(),title:'An old article',excerpt:'这是已经保存的中文摘要。'});installModules([reader]);await publishArticle(old.articleId);
  const chinese=await upsertMaterial({...input(),title:'已经是中文的标题',excerpt:'这是中文摘要。',language:'zh'});
  await runAll();
  assert.deepEqual((await detail(old.articleId)).metadataTranslation,{title:'中文译文：An old article',summary:'这是已经保存的中文摘要。'});
  assert.equal((await detail(chinese.articleId)).metadataTranslation??null,null);
});

test('metadata uses a plain text prompt and rejects model-added markup while retaining literal source tags',async()=>{
  const {articleId}=await upsertMaterial({...input(),title:'Use <model> with <code>',excerpt:'A < B & C > D',bodyHtml:undefined,bodyText:undefined,bodyStatus:'pending'});
  await translateMetadataPending();
  assert.match(lastPrompt,/纯文本/);assert.doesNotMatch(lastPrompt,/<a id="L0">/);
  assert.deepEqual((await detail(articleId)).metadataTranslation,{title:'中文译文：Use <model> with <code>',summary:'中文译文：A < B & C > D'});
  const bad=await upsertMaterial({...input(),title:'Reject new markup',bodyHtml:undefined,bodyText:undefined,bodyStatus:'pending'});
  addedMarkup=true;
  try{await translateMetadataPending();assert.equal((await detail(bad.articleId)).metadataTranslation??null,null);
    const [state]=await sql`SELECT attempts FROM reader_metadata_translations WHERE article_id=${bad.articleId}`;assert.equal(state!.attempts,1);
  }finally{addedMarkup=false;}
});

test('reading legacy metadata unwraps injected tags without model calls or storage changes',async()=>{
  const {articleId}=await upsertMaterial({...input(),title:'Legacy metadata',excerpt:'An original summary.'});
  await translateMetadataPending();
  await sql`UPDATE reader_metadata_translations SET title='<a id="L0">旧标题</a>',summary='保留<a id="L1">摘要</a>。' WHERE article_id=${articleId}`;
  const calls=provider.hits();assert.deepEqual((await detail(articleId)).metadataTranslation,{title:'旧标题',summary:'保留摘要。'});
  const list=(await app.inject('/api/site/articles?sourceId='+source)).json();assert.deepEqual(list.items.find((entry:{id:string})=>entry.id===articleId).metadataTranslation,{title:'旧标题',summary:'保留摘要。'});
  assert.equal(provider.hits(),calls);assert.match((await sql`SELECT summary FROM reader_metadata_translations WHERE article_id=${articleId}`)[0]!.summary,/<a id=/);
});

test('public cleanup renders matching original and translated bodies without invalidating saved translations',async()=>{
  const material={...input('<p>Read <a href="https://example.org/docs">Docs<span>(opens in a new window)</span></a>.</p>'),url:'https://openai.com/index/'+tag()};
  const {articleId}=await upsertMaterial(material);await run();
  const translated='<p>阅读<a href="https://example.org/docs">文档<span>（在新窗口中打开）</span></a>。</p>';
  await sql`UPDATE reader_translations SET body_html=${translated},complete=true WHERE article_id=${articleId}`;
  const before=(await sql`SELECT source_html,body_html,body_revision,status FROM reader_translations WHERE article_id=${articleId}`)[0],calls=provider.hits();
  const item=await detail(articleId);assert.doesNotMatch(item.body.html,/opens in a new window/);assert.doesNotMatch(item.body.html,/在新窗口中打开/);assert.equal(item.body.complete,true);
  assert.deepEqual((await sql`SELECT source_html,body_html,body_revision,status FROM reader_translations WHERE article_id=${articleId}`)[0],before);assert.equal(provider.hits(),calls);
});

test('metadata follows effective publication values and rejects stale answers without changing body identity',async()=>{
  const {articleId}=await upsertMaterial({...input(),title:'Before metadata revision',excerpt:'Before summary.'});
  hold=gate();asked=gate();
  // Body work is already saved so the held request belongs to the title and summary.
  await sql`UPDATE reader_translations SET status='skipped' WHERE article_id=${articleId}`;
  const active=runAll();await asked.promise;
  try{
    await sql`INSERT INTO editorial_overrides(article_id,fields) VALUES(${articleId},${sql.json({title:'After metadata revision',summary:'After summary.'})})`;
    await publishArticle(articleId);
  }finally{const release=hold;hold=null;release.open(undefined);}
  await active;assert.equal((await detail(articleId)).metadataTranslation??null,null);
  await runAll();assert.deepEqual((await detail(articleId)).metadataTranslation,{title:'中文译文：After metadata revision',summary:'中文译文：After summary.'});
  await sql`UPDATE editorial_overrides SET fields=${sql.json({title:'人工中文标题',summary:'人工中文摘要。'})} WHERE article_id=${articleId}`;await publishArticle(articleId);
  assert.equal((await detail(articleId)).metadataTranslation??null,null);
  await runAll();assert.equal((await detail(articleId)).title,'人工中文标题');assert.equal((await detail(articleId)).metadataTranslation??null,null);
});

test('metadata respects switches and budgets, replays paid answers and waits on unknown receipts',async()=>{
  const {articleId}=await upsertMaterial({...input(),title:'Budgeted metadata',bodyHtml:undefined,bodyText:undefined,bodyStatus:'pending'}),before=provider.hits();
  process.env.MODEL_CALLS_ENABLED='false';await runAll();assert.equal(provider.hits(),before);process.env.MODEL_CALLS_ENABLED='true';
  await sql`UPDATE budgets SET per_minute=0,per_hour=0,per_day=0 WHERE service='llm'`;
  try{await runAll();assert.equal(provider.hits(),before);assert.equal((await sql`SELECT attempts FROM reader_metadata_translations WHERE article_id=${articleId}`)[0]!.attempts,0);}
  finally{await sql`UPDATE budgets SET per_minute=1000,per_hour=1000,per_day=1000 WHERE service='llm'`;}
  await runAll();assert.ok((await detail(articleId)).metadataTranslation);const calls=provider.hits();
  await sql`UPDATE reader_metadata_translations SET status='pending',title=NULL,summary=NULL WHERE article_id=${articleId}`;
  await runAll();assert.equal(provider.hits(),calls);assert.ok((await detail(articleId)).metadataTranslation);
  const [receipt]=await sql`SELECT id FROM receipts WHERE purpose='translate_metadata' AND subject=${'article:'+articleId+'@0'}`;assert.ok(receipt);
  await sql`UPDATE receipts SET status='unknown' WHERE id=${receipt.id}`;
  await sql`UPDATE reader_metadata_translations SET status='pending',title=NULL,summary=NULL WHERE article_id=${articleId}`;
  await runAll();assert.equal(provider.hits(),calls);assert.equal((await detail(articleId)).metadataTranslation??null,null);
  assert.equal((await sql`SELECT attempts FROM reader_metadata_translations WHERE article_id=${articleId}`)[0]!.attempts,0);
  await sql.begin(tx=>releaseUnknownReceipt(tx,Number(receipt.id),'confirmed metadata test release'));
  await runAll();assert.equal(provider.hits(),calls+1);assert.ok((await detail(articleId)).metadataTranslation);
});

test('metadata uses only public snippet senses and a model change cannot bypass unresolved billing',async()=>{
  await translateMetadataPending();
  const {articleId}=await upsertMaterial({...input('<p>Body-only terms and an access token.</p>'),title:'Watermarks in event streams'});
  await translateMetadataPending();
  assert.match(JSON.stringify(lastInput),/水位线/);
  assert.doesNotMatch(JSON.stringify(lastInput),/access token|Body-only|令牌/);
  const [row]=await sql`UPDATE receipts SET status='unknown' WHERE purpose='translate_metadata' AND subject=${'article:'+articleId+'@0'} RETURNING id`;
  await sql`UPDATE reader_metadata_translations SET status='pending',title=NULL WHERE article_id=${articleId}`;
  const before=provider.hits(),previous=process.env.LLM_BASE_URL;
  const local=await stub(()=>({}));
  try{
    process.env.LLM_MODEL='different-model';process.env.LLM_BASE_URL=local.url+'/v1';
    await translateMetadataPending();
    assert.equal(local.hits(),0);
    assert.equal((await sql`SELECT attempts FROM reader_metadata_translations WHERE article_id=${articleId}`)[0]?.attempts,0);
  }finally{
    process.env.LLM_MODEL='translation-fixture';process.env.LLM_BASE_URL=previous;await local.close();
    await sql.begin(tx=>releaseUnknownReceipt(tx,Number(row!.id),'confirmed metadata release'));
  }
  await translateMetadataPending();assert.equal(provider.hits(),before+1);
  await run();
});

test('metadata with newly added senses reuses an exact pre-glossary receipt',async()=>{
  const title='Watermarks in photos';
  const {articleId}=await upsertMaterial({...input(),title,bodyHtml:undefined,bodyText:undefined,bodyStatus:'pending'});
  const model='translation-fixture';
  const body={model,messages:[{role:'system',content:metadataSystem},{role:'user',content:JSON.stringify({segments:[title]})}],
    temperature:0.2,max_tokens:Math.ceil(title.length*1.2)+400,response_format:{type:'json_object'}};
  const old=await paidRequest({service:'llm',model,purpose:'translate_metadata',subject:'article:'+articleId+'@0',
    identity:{articleId,bodyRevision:0,base:provider.url+'/v1',body}},
    async()=>({response:{choices:[{message:{content:JSON.stringify({t:['照片中的水印']})}}]}}));
  const before=provider.hits();
  await translateMetadataPending();
  assert.equal(provider.hits(),before);
  assert.equal((await detail(articleId)).metadataTranslation.title,'照片中的水印');
  assert.equal((await sql`SELECT status FROM receipts WHERE id=${old.receiptId}`)[0]?.status,'completed');
});

test('a title metaphor is checked against its public summary, with no body or extra model call',async()=>{
  const {articleId}=await upsertMaterial({...input(),title:'The Transposed Organization',excerpt:'A matrix of teams and functions.',
    bodyHtml:undefined,bodyText:undefined,bodyStatus:'pending'});
  const previous=process.env.LLM_BASE_URL;
  const local=await stub(()=>({choices:[{message:{content:JSON.stringify({t:['被颠覆的组织','团队和职能构成的矩阵。']})}}]}));
  process.env.LLM_BASE_URL=local.url+'/v1';
  try{
    const result=await translateMetadataPending();
    assert.equal(local.hits(),1);
    const [row]=await sql`SELECT id FROM receipts WHERE subject=${'article:'+articleId+'@0'} AND purpose='translate_metadata'`;
    assert.deepEqual(result.checks,[{articleId,receiptId:Number(row!.id),field:'title',kind:'term'}]);
    assert.equal((await detail(articleId)).metadataTranslation.title,'被颠覆的组织');
  }finally{process.env.LLM_BASE_URL=previous;await local.close();}
});

test('a metadata backlog still lets a newly collected body translate in the same scheduled run',async()=>{
  const {articleId}=await upsertMaterial({...input(),title:'Fair translation scheduling'}),now=Date.now;let elapsed=0;
  Date.now=()=>now()+elapsed;onAnswer=()=>{elapsed+=241_000;onAnswer=null;};
  try{await runAll();const item=await detail(articleId);assert.ok(item.metadataTranslation);assert.ok(item.body?.language === 'translation');}
  finally{Date.now=now;onAnswer=null;}
});

test("thirty waiting metadata receipts leave capacity for the next eligible article", async () => {
  const ids: string[] = [];
  try {
    for (let i=0; i<31; i++) ids.push((await upsertMaterial({...input(), title:"Waiting "+i,
      bodyHtml:undefined, bodyText:undefined, bodyStatus:"pending"})).articleId);
    await translateMetadataPending();
    const subjects = ids.map(id => "article:"+id+"@0");
    const rows = await sql`UPDATE receipts SET status='unknown' WHERE purpose='translate_metadata'
      AND subject IN ${sql(subjects)} RETURNING subject`;
    assert.equal(rows.length, 30);
    await sql`UPDATE reader_metadata_translations SET status='pending',title=NULL WHERE article_id IN ${sql(ids)}`;
    const calls = provider.hits();
    await translateMetadataPending();
    assert.equal(provider.hits(), calls+1);
  } finally { await sql`DELETE FROM articles WHERE id IN ${sql(ids)}`; }
});

test("newly lost metadata responses count towards the batch cap but waiting receipts do not", async () => {
  const lost = await stub(() => disconnect);
  const ids: string[] = [];
  try {
    process.env.LLM_BASE_URL=lost.url+"/v1";
    for (let i=0; i<35; i++) ids.push((await upsertMaterial({...input(), title:"Disconnect "+i,
      bodyHtml:undefined,bodyText:undefined,bodyStatus:"pending"})).articleId);
    await translateMetadataPending();
    assert.equal(lost.hits(),30);
    await translateMetadataPending();
    assert.equal(lost.hits(),35);
    const waiting=await sql`SELECT 1 FROM reader_metadata_translations WHERE article_id IN ${sql(ids)}
      AND status='pending' AND attempts=0`;
    assert.equal(waiting.length,35);
  } finally {
    process.env.LLM_BASE_URL=provider.url+"/v1";
    await lost.close();
    if(ids.length) await sql`DELETE FROM articles WHERE id IN ${sql(ids)}`;
  }
});

test('a round attempts at most thirty metadata articles even when all paid answers are invalid',async()=>{
  const ids:string[]=[];
  for(let i=0;i<31;i++)ids.push((await upsertMaterial({...input(),title:'Invalid metadata '+i,bodyHtml:undefined,bodyText:undefined,bodyStatus:'pending'})).articleId);
  const before=provider.hits();invalidAnswers=true;
  try{await translateMetadataPending();assert.equal(provider.hits()-before,30);}
  finally{invalidAnswers=false;await sql`DELETE FROM articles WHERE id IN ${sql(ids)}`;}
});

test('English titles and summaries containing Chinese product names still translate',async()=>{
  const title='What 通义千问 teaches us about open models',summary='Lessons from 通义千问 for building better coding agents.';
  const {articleId}=await upsertMaterial({...input(),title,excerpt:summary,bodyHtml:undefined,bodyText:undefined,bodyStatus:'pending'});
  await runAll();assert.deepEqual((await detail(articleId)).metadataTranslation,{title:'中文译文：'+title,summary:'中文译文：'+summary});
});

test('reading time follows the current translation in the list, detail and related articles',async()=>{
  const sourceId='translation-timing-'+tag();
  await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES(${sourceId},'Timing fixture','rss',true)`;
  const original=input();
  const {articleId}=await upsertMaterial({...original,sourceId});
  const {articleId:other}=await upsertMaterial({...input('<p><a href="'+original.url+'">Study</a></p>'),sourceId});
  const translated='<p>'+'译文'.repeat(350)+'</p>';
  await sql`UPDATE reader_translations SET status='partial',body_html=${translated},complete=false WHERE article_id=${articleId}`;
  async function times(){
    const list=(await app.inject('/api/site/articles?sourceId='+sourceId)).json();
    const item=await detail(articleId),related=(await detail(other)).related;
    const find=(rows:{id:string;readingMinutes:number|null}[])=>rows.find(row=>row.id===articleId)!.readingMinutes;
    return [find(list.items),item.readingMinutes,item.body?.readingMinutes??null,find(related)];
  }
  assert.deepEqual(await times(),[2,2,2,2]);
  await sql`UPDATE reader_translations SET source_html='<p>Earlier version</p>' WHERE article_id=${articleId}`;
  assert.deepEqual(await times(),[1,1,1,1]);
});

test('citation evidence uses original anchors only and never guesses a missing translated duplicate',async()=>{
  const destination=input(),unrelated=input();
  const target=await upsertMaterial(destination),other=await upsertMaterial(unrelated);
  const anchor=(url:string,text:string)=>'<a href="'+url+'">'+text+'</a>';
  const from=await upsertMaterial(input('<p>First '+anchor(destination.url,'study')+' and '+anchor(destination.url,'again')+'</p>'));
  const translated='<p>'+anchor(unrelated.url,'新增链接')+anchor(destination.url,'研究')+anchor(destination.url,'再次提及')+'</p>';
  await sql`UPDATE reader_translations SET status='translated',body_html=${translated},complete=true WHERE article_id=${from.articleId}`;
  const initial=await detail(from.articleId);
  assert.equal(initial.body.language,'translation');
  assert.deepEqual(initial.references.outgoing.map((row:{id:string})=>row.id),[target.articleId]);
  assert.deepEqual((await detail(other.articleId)).references.incoming,[]);
  const base='/api/site/items/'+from.articleId+'/references/';
  assert.equal((await app.inject(base+other.articleId)).statusCode,404);
  const evidence=(await app.inject(base+target.articleId)).json().contexts;
  assert.deepEqual(evidence.map((row:{anchor:string})=>row.anchor),['study','again']);
  const indices=(positions:Record<string,number>)=>evidence.map((row:{key:string})=>positions[row.key]);
  assert.deepEqual(indices(initial.references.positions),[1,2]);
  await sql`UPDATE reader_translations SET body_html=${'<p>'+anchor(destination.url,'只剩一处')+'</p>'} WHERE article_id=${from.articleId}`;
  assert.deepEqual((await detail(from.articleId)).references.positions,{});
  await sql`UPDATE reader_translations SET source_html='<p>Earlier version</p>' WHERE article_id=${from.articleId}`;
  assert.deepEqual(indices((await detail(from.articleId)).references.positions),[0,1]);
});
