import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sql, closeDb } from "@agidawn/backend/db";
import { stopBoss } from "@agidawn/backend/jobs/queue";
import { upsertMaterial } from "@agidawn/backend/content/materials";
import {refreshPublishedReading} from "../scripts/refresh-reading.ts";
import * as pool from "@agidawn/backend/publication/pool";

after(async () => { await stopBoss(); await closeDb(); });

test('public search joins original inline words and ignores text absent from the current HTML',async()=>{
  const sourceId='original-inline-search';
  await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES(${sourceId},'Inline fixture','rss',true)`;
  await upsertMaterial({sourceId,title:'Visible text',url:'https://example.org/inline-search',
    bodyHtml:'<p>人工<em>智能</em>技术 re<strong>ad</strong> carefully.</p><p><a title="attributeonly" href="https://secreturl.example">First</a></p><p>Second</p><p>Co<em title="a > b">de</em><b>x</b> &amp; C++</p>',
    bodyText:'人工 智能 技术 re ad carefully. First Second staleindexonly',bodyStatus:'ok',via:'fetch'});
  for(const q of ['人工智能','read','人工智能 read']){
    const page=await pool.loadReaderList({sourceId,q});assert.equal(page.total,1,q);
    assert.ok(page.items[0]!.matches?.some(hit=>hit.field==='body'&&hit.language==='original'&&hit.snippet.includes('人工智能技术 read')));
  }
  for(const q of ['ad','FirstSecond','attributeonly','secreturl','staleindexonly'])assert.equal((await pool.loadReaderList({sourceId,q})).total,0,q);
  for(const q of ['codex','Codex 人工智能','C++','&'])assert.equal((await pool.loadReaderList({sourceId,q})).total,1,q);
  await sql`UPDATE sources SET site_fulltext=false WHERE id=${sourceId}`;
  assert.equal((await pool.loadReaderList({sourceId,q:'人工智能'})).total,0);
});

test("reading projections agree with live results, miss on HTML-only changes and never confer permission", async () => {
  const sourceId="projection-match";
  await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES(${sourceId},'Projection','rss',true)`;
  const body="A long excerpt that matches the current article";
  const {articleId}=await upsertMaterial({sourceId,title:"Reading projection",url:"https://example.org/projection",
    bodyHtml:"<p>"+body+"<b> cached</b> "+"content ".repeat(800)+"</p>",bodyText:body+" cached "+"content ".repeat(800),
    excerpt:body,bodyStatus:"ok",via:"fetch"});
  const list=(q?:string)=>pool.loadReaderList({sourceId,q});
  const warm=await list("cached"), item=warm.items[0]!;
  assert.ok(item.readingMinutes!>1);
  assert.equal(item.summaryTruncated,true);
  const [row]=await sql`DELETE FROM publication_reading WHERE article_id=${articleId} RETURNING metrics,original_text`;
  assert.equal(row!.metrics.readingMinutes,item.readingMinutes);
  assert.ok(row!.original_text.includes("cached"));
  assert.deepEqual(await list("cached"),warm);
  await assert.rejects(refreshPublishedReading("not_this_database"), /database name must match/);
  assert.ok((await refreshPublishedReading(sql.options.database)).refreshed>=1);
  assert.equal((await refreshPublishedReading(sql.options.database)).refreshed,0);
  assert.deepEqual(await list("cached"),warm);
  await sql`UPDATE articles SET body_html='<p>replacement</p>' WHERE id=${articleId}`;
  assert.equal((await list("cached")).total,0);
  assert.equal((await list("replacement")).items[0]!.readingMinutes,1);
  await refreshPublishedReading(sql.options.database);
  await sql`UPDATE sources SET site_fulltext=false WHERE id=${sourceId}`;
  assert.equal((await list("replacement")).total,0);
  const restricted=(await list()).items[0]!;
  assert.equal(restricted.readingMinutes,null);
  assert.equal(restricted.summaryTruncated,false);
  assert.equal(restricted.bodyState.status,"not-permitted");
});

test('public search counts and paginates cleaned summaries in both languages',async()=>{
  const {installModules,serverModules}=await import('@agidawn/backend/modules'),{default:reader}=await import('../modules/reader/server.ts');
  const installed=serverModules();installModules([reader]);
  try{
    const sourceId='clean-summary-search';await sql`INSERT INTO sources(id,name,kind) VALUES(${sourceId},'Summary fixture','rss')`;
    for(let n=0;n<27;n++){
      const title='A new offer '+n,summary=`Useful introduction ${n}. The post ${title} appeared first on Tailonly publisher .`;
      const {articleId:id}=await upsertMaterial({sourceId,title,excerpt:summary,url:'https://blogs.microsoft.com/blog/summary-'+n,via:'fetch'});
      await sql`INSERT INTO reader_metadata_translations(article_id,source_title,source_summary,title,summary,status)
        VALUES(${id},${title},${summary},${'新计划'+n},${'有效摘要。 《新计划'+n+'》一文首次发布于尾注独有站点。'},'translated')`;
    }
    const {articleId:real}=await upsertMaterial({sourceId,title:'The word appeared is visible',excerpt:'An independent introduction.',url:'https://example.org/real-word',via:'fetch'});
    const genuine=await pool.loadReaderList({sourceId,q:'appeared',page:2});
    assert.equal(genuine.total,1);assert.equal(genuine.pageCount,1);assert.equal(genuine.page,1);assert.deepEqual(genuine.items.map(item=>item.id),[real]);
    assert.ok(genuine.items[0]!.matches?.some(hit=>hit.field==='title'&&hit.snippet.includes('appeared')));
    for(const q of ['Tailonly','尾注独有'])assert.equal((await pool.loadReaderList({sourceId,q})).total,0,q);
    for(const [q,language] of [['introduction Useful','original'],['有效摘要','translation']] as const){
      const page=await pool.loadReaderList({sourceId,q,page:2});assert.equal(page.total,27);assert.equal(page.pageCount,2);assert.equal(page.items.length,2);
      for(const item of page.items){
        const hit=item.matches?.find(hit=>hit.field==='summary'&&hit.language===language);assert.ok(hit);
        assert.doesNotMatch(hit.snippet,/appeared first|首次发布于/);
      }
    }
  }finally{installModules(installed);}
});

test('public source search uses the displayed name and returns source evidence',async()=>{
  const sourceId='public-source-search';await sql`INSERT INTO sources(id,name,kind) VALUES(${sourceId},'X: Ada（内部（注释）内容） (@ada)','rss')`;
  await upsertMaterial({sourceId,title:'Source name example',url:'https://example.org/source-name',via:'fetch'});
  const page=await pool.loadReaderList({sourceId,q:'Ada'});assert.equal(page.total,1);assert.equal(page.items[0]!.source.name,'Ada');
  assert.ok(page.items[0]!.matches?.some(hit=>hit.field==='source'&&hit.snippet==='Ada'));
  assert.equal((await pool.loadReaderList({sourceId,q:'内部'})).total,0);
});

test('SQL search summaries and source names match their displayed text cleanup',async()=>{
  const {summarySearchText,sourceSearchText}=await import('@agidawn/backend/publication/search-text');
  const {cleanSummary}=await import('@agidawn/backend/content/snippets'),{publicSourceName}=await import('@agidawn/backend/publication/rules');
  const examples:Array<[string|null,string,string,string|null]>=[
    [null,'Title','https://example.org',null],
    [' \tUseful\u00a0summary\uFEFF ','Title','https://example.org','Useful summary'],
    ['Useful summary. The post C++ [x] (.*) \\ guide appeared first on Publisher .','C++ [x] (.*) \\ guide','https://example.org','Useful summary.'],
    ['Useful summary. The post Another title appeared first on Publisher .','Title','https://example.org','Useful summary. The post Another title appeared first on Publisher .'],
    ['有效摘要。 《C++ [x]》一文首次发布于站点。','C++ [x]','https://www.blogs.microsoft.com/post','有效摘要。'],
    ['有效摘要。 《Title》一文首次发布于站点。','Title','https://example.org','有效摘要。 《Title》一文首次发布于站点。'],
    ['Uber.','Title','https://www.uber.com/post',null],
    ['Uber.','Title','https://example.org','Uber.'],
    ['Complete sentence. An incomplete apostrophe&','Title','https://ghuntley.com/post','Complete sentence.'],
    ['First sentence. Last intact sentence! Another fragment&','Title','https://ghuntley.com/post','First sentence. Last intact sentence!'],
    ['Fragment&','Title','https://ghuntley.com/post','Fragment'],
    ['Fragment &','Title','https://ghuntley.com/post','Fragment &'],
  ];
  for(const [summary,title,url,expected] of examples){
    assert.equal(cleanSummary(summary,{title,url}),expected);
    const [row]=await sql`SELECT ${summarySearchText(sql`${summary}`,sql`${title}`,sql`${url}`)} AS text`;assert.equal(row!.text,expected,summary??'null');
  }
  for(const [name,expected] of [['X: Ada（内部（注释）内容） (@ada)','Ada'],['X: (@owner)','@owner'],[' （说明） ','（说明）'],['Ordinary source','Ordinary source']]){
    assert.equal(publicSourceName(name!),expected);
    const [row]=await sql`SELECT ${sourceSearchText(sql`${name}`)} AS text`;assert.equal(row!.text,expected,name);
  }
});

test('SQL body search strips complete quoted tags, joins inline text and decodes entities once',async()=>{
  const {htmlSearchText,metadataSearchText}=await import('@agidawn/backend/publication/search-text');
  const examples=[
    ['<p>人工<em>智能</em></p><p>边界</p>','人工智能 边界'],
    ['<ul><li>Parent<ul><li>Child</li></ul>Trailing</li></ul>','Parent Child Trailing'],
    ['<p>Before<br>After</p>','Before After'],
    ['<h2\tid="title">Header</h2><p>A<br/>B<em>C</em>D</p>','Header A BCD'],
    ["<p>re<a title='compare a > b and c < d'>a</a>d</p>",'read'],
    ['<p data-reader-embed="<p no end">Visible <em>text</em></p>','Visible text'],
    ['<p><a href="https://secret.example" title="Platforms > Xbox">Visible</a></p>','Visible'],
    ['<p data-reader-embed="<a no end">Visible <em>text</em></p>','Visible text'],
    ['<p data-reader-embed="<em>attribute only</em>">Actual text</p>','Actual text'],
    ['<p>&amp;lt;literal&amp;gt; &lt;code&gt; &nbsp; &amp;</p>','&lt;literal&gt; <code> &'],
  ];
  for(const [html,expected] of examples){const [row]=await sql`SELECT ${htmlSearchText(sql`${html}`)} AS text`;assert.equal(row!.text,expected,html);}
  const [metadata]=await sql`SELECT ${metadataSearchText(sql`${'使用 <model> 和 <a id="L0">标签</a>'}`,sql`${'Use <model>.'}`)} AS text`;
  assert.equal(metadata!.text,'使用 <model> 和 标签');
});

test('searched pages include topic alternatives from the matching public set before the topic and page filters',async()=>{
  const sourceId='facet-fixture';
  await sql`INSERT INTO sources(id,name,kind) VALUES(${sourceId},'Facet fixture','rss')`;
  for(const tag of ['facet-a','facet-b','facet-c']){
    await sql`INSERT INTO article_topics(slug,name,group_key,definition,tags) VALUES(${tag},${tag},'field','Facet fixture',${[tag]}::text[])`;
  }
  for(const [tag,title] of [['facet-a','Matched first'],['facet-b','Matched second'],['facet-c','Different article']] as const){
    const {articleId}=await upsertMaterial({sourceId,title,url:'https://example.org/'+tag,via:'fetch'});
    await sql`UPDATE publications SET tags=${[tag]}::text[] WHERE article_id=${articleId}`;
  }
  for(const [topic,total] of [['facet-a',1],['facet-c',0]] as const){
    const page=await pool.loadReaderList({sourceId,q:'Matched',topic,page:2});
    assert.equal(page.total,total);assert.equal(page.page,1);
    assert.deepEqual(page.topics?.filter(t=>t.slug.startsWith('facet-')).map(t=>[t.slug,t.total]).sort(),[['facet-a',1],['facet-b',1],['facet-c',0]]);
  }
});

test('public search matches current translated text, technical words and mixed languages without leaking revoked bodies',async()=>{
  const {installModules,serverModules}=await import('@agidawn/backend/modules');
  const {default:reader}=await import('../modules/reader/server.ts');
  const installed=serverModules();installModules([reader]);
  try{
    const sourceId='translated-public-search';
    await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES(${sourceId},'Search fixture','rss',true)`;
    const {articleId:id}=await upsertMaterial({sourceId,title:'An ad stack for agents',excerpt:'Original summary',url:'https://example.org/public-search',bodyHtml:'<p>Original body content.</p>',bodyText:'Original body content.',bodyStatus:'ok',via:'fetch'});
    const [a]=await sql`SELECT body_html,body_revision FROM articles WHERE id=${id}`;
    await sql`INSERT INTO reader_metadata_translations(article_id,source_title,source_summary,title,summary,status) VALUES(${id},'An ad stack for agents','Original summary','每任务成本与广告系统','中文摘要','translated') ON CONFLICT(article_id) DO UPDATE SET source_title=excluded.source_title,source_summary=excluded.source_summary,title=excluded.title,summary=excluded.summary,status=excluded.status`;
    await sql`INSERT INTO reader_translations(article_id,body_revision,source_html,body_html,status,complete) VALUES(${id},${a!.body_revision},${a!.body_html},'<p>人工<em>智能</em> 稳定译文 &amp;lt;token&amp;gt;</p><p><a title="secretattribute > boundary" href="https://secreturl.example">可见文字</a></p>','translated',true) ON CONFLICT(article_id) DO UPDATE SET body_revision=excluded.body_revision,source_html=excluded.source_html,body_html=excluded.body_html,status=excluded.status,complete=true`;
    const search=(q:string)=>pool.loadReaderList({sourceId,q});
    for(const q of ['每任务成本','中文摘要','人工智能','ad 智能','可见文字'])assert.equal((await search(q)).total,1,q);
    for(const q of ['read','secretattribute','secreturl'])assert.equal((await search(q)).total,0,q);
    const match=(await search('人工智能')).items[0]!;
    assert.ok(match.matches?.some(hit=>hit.field==='body'&&hit.language==='translation'&&hit.snippet.includes('人工智能')));
    await sql`UPDATE reader_translations SET body_html='<p>另一份新译文</p>' WHERE article_id=${id}`;
    assert.equal((await search('稳定译文')).total,0);assert.equal((await search('新译文')).total,1);
    await sql`UPDATE sources SET site_fulltext=false WHERE id=${sourceId}`;
    assert.equal((await search('新译文')).total,0);assert.equal((await search('每任务成本')).total,1);
    await sql`UPDATE sources SET site_fulltext=true WHERE id=${sourceId}`;
    await sql`UPDATE articles SET body_revision=body_revision+1 WHERE id=${id}`;
    assert.equal((await search('新译文')).total,0);
    await sql`UPDATE publications SET title='Changed title' WHERE article_id=${id}`;
    assert.equal((await search('每任务成本')).total,0);
  }finally{installModules(installed);}
});

test('English search respects word edges while preserving technical punctuation',async()=>{
  const sourceId='word-edge-search';await sql`INSERT INTO sources(id,name,kind) VALUES(${sourceId},'Word fixture','rss')`;
  for(const title of ['Read and load a stack','An ad stack','C++ foo.bar agent-tools'])await upsertMaterial({sourceId,title,url:'https://example.org/words/'+encodeURIComponent(title),bodyStatus:'pending',via:'fetch'});
  assert.equal((await pool.loadReaderList({sourceId,q:'ad stack'})).total,1);
  for(const q of ['C++','foo.bar','agent-tools'])assert.equal((await pool.loadReaderList({sourceId,q})).total,1,q);
});

test("reader numbered pages count matching articles, jump directly and protect restricted body search", async () => {
  assert.equal(typeof pool.loadReaderList, "function");
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,site_fulltext,tags)
    VALUES ('reader-query','Reader query','rss','T1','editorial',true,ARRAY['agent'])`;
  const discovered = new Date("2026-10-26T16:00:00Z");
  const rows = Array.from({ length: 2105 }, (_, i) => ({
    id: `reader-query-${String(i).padStart(5, "0")}`, source_id: "reader-query", identity_key: `reader-query:${i}`,
    url: `https://example.com/reader-query/${i}`, title: `Original article ${i}`, discovered_at: discovered,
    timeline_at: discovered, body_status: "pending",
  }));
  await sql`INSERT INTO articles ${sql(rows)}`;
  await sql`INSERT INTO publications (article_id,source_id,title,url,channel,first_party,eligible,timeline_at,sort_at,discovered_at,search_text)
    SELECT id,source_id,title,url,'news',true,true,discovered_at,discovered_at,discovered_at,lower(title) FROM articles WHERE source_id='reader-query'`;
  const ids = new Set<string>();
  for(let number=1;number<=22;number++) {
    const page = await pool.loadReaderList({ sourceId: "reader-query", limit: 100, page:number });
    assert.equal(page.total,2105);assert.equal(page.pageCount,22);assert.equal(page.page,number);assert.equal(page.limit,100);
    for (const item of page.items) { assert.ok(!ids.has(item.id), "no duplicate at tied timestamps"); ids.add(item.id); }
  }
  assert.equal(ids.size, 2105);
  assert.ok(ids.has("reader-query-00000"));
  const first = await pool.loadReaderList({ sourceId: "reader-query", from: "2026-10-27", to: "2026-10-27" });
  assert.equal(first.items.length,25,"default size and inclusive Shanghai calendar boundary");assert.equal(first.total,2105);assert.equal(first.pageCount,85);
  for(const [limit,firstId] of [[25,'reader-query-02054'],[50,'reader-query-02004'],[100,'reader-query-01904']] as const){
    const page=await pool.loadReaderList({sourceId:'reader-query',q:'Original article',limit,page:3});
    assert.equal(page.items.length,limit);assert.equal(page.items[0]!.id,firstId);assert.equal(page.total,2105);
  }
  const last=await pool.loadReaderList({sourceId:'reader-query',limit:100,page:Number.MAX_SAFE_INTEGER});
  assert.equal(last.page,22);assert.equal(last.items.length,5);assert.equal(last.items.at(-1)!.id,'reader-query-00000');
  const empty=await pool.loadReaderList({sourceId:'reader-query',to:'2026-10-26',page:99});
  assert.deepEqual(empty,{items:[],total:0,page:1,limit:25,pageCount:0});
  for (const query of [{limit:0},{limit:40},{limit:101},{page:0},{page:-1},{page:1.5},{page:Infinity},{page:Number.MAX_SAFE_INTEGER+1},{from:"2026-02-30"},{q:"a".repeat(201)}]) {
    await assert.rejects(pool.loadReaderList(query));
  }
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id='reader-query-02104'`;
  const visible=await pool.loadReaderList({sourceId:'reader-query',q:'Original article'});
  assert.equal(visible.total,2104);assert.equal(visible.items[0]!.id,'reader-query-02103');
  const { articleId } = await upsertMaterial({ sourceId: "reader-query", title: "Long original", url: "https://example.com/long-reader",
    bodyText: "preface ".repeat(2000) + " uniquetailreader", bodyHtml: "<p>Long original uniquetailreader</p>", bodyStatus: "ok", via: "fetch" });
  assert.ok((await pool.loadReaderList({ q: "uniquetailreader" })).items.some(i => i.id === articleId));
  await sql`UPDATE sources SET site_fulltext=false WHERE id='reader-query'`;
  const restricted=await pool.loadReaderList({ q: "uniquetailreader" });
  assert.equal(restricted.items.length,0,"revocation immediately protects body matches");assert.equal(restricted.total,0);
  assert.ok((await pool.loadReaderList({ q: "Long original" })).items.some(i => i.id === articleId));
});

test("topic pagination reaches articles within the same millisecond and at identical timestamps", async () => {
  await sql`INSERT INTO sources(id,name,kind) VALUES('reader-precision','Precise dates','rss')`;
  await sql`INSERT INTO article_topics(slug,name,group_key,definition,tags)
    VALUES('reader-precision','Precise topic','field','Timestamp pagination',ARRAY['reader-precision'])`;
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at)
    SELECT id,'reader-precision',id,'https://example.com/'||id,'Precise topic article',at,at
    FROM (VALUES
      ('reader-precision-z','2026-10-27T12:00:00.123456Z'::timestamptz),
      ('reader-precision-y','2026-10-27T12:00:00.123456Z'::timestamptz),
      ('reader-precision-x','2026-10-27T12:00:00.123400Z'::timestamptz),
      ('reader-precision-w','2026-10-27T12:00:00.122999Z'::timestamptz)
    ) AS fixture(id,at)`;
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at)
    SELECT 'reader-precision-lead-'||n,'reader-precision','reader-precision-lead-'||n,'https://example.com/precise/'||n,
      'Precise topic article','2026-10-28T00:00:00Z','2026-10-28T00:00:00Z' FROM generate_series(1,24) AS n`;
  await sql`INSERT INTO publications(article_id,source_id,title,url,channel,first_party,eligible,timeline_at,sort_at,discovered_at,tags,search_text)
    SELECT id,source_id,title,url,'news',true,true,discovered_at,discovered_at,discovered_at,ARRAY['reader-precision'],'precise topic article'
    FROM articles WHERE source_id='reader-precision'`;
  for(const q of [undefined,'Precise']){
    const ids:string[]=[];
    for(const number of [1,2]){
      const page=await pool.loadReaderList({topic:'reader-precision',q,page:number});
      assert.equal(page.total,28);assert.equal(page.pageCount,2);
      ids.push(...page.items.map(item=>item.id));
    }
    assert.equal(new Set(ids).size,28);
    assert.deepEqual(ids.slice(24),['reader-precision-z','reader-precision-y','reader-precision-x','reader-precision-w']);
  }
});

test('article API validates page and size parameters before querying',async()=>{
  const {buildApp}=await import('../apps/api/src/app.ts'),app=await buildApp();
  try{
    for(const endpoint of ['articles','topics']){
      const response=await app.inject('/api/site/'+endpoint+'?q=one+two+three+four+five+six+seven');
      assert.equal(response.statusCode,400);
      assert.match(response.json().detail,/最多输入 6 个关键词/);
    }
    for(const query of ['page=0','page=-1','page=1.5','page=1e2','page=Infinity','page=9007199254740992','limit=40','limit=26','limit=25.0','limit=101','page=','cursor=retired']){
      const response=await app.inject('/api/site/articles?'+query);
      assert.equal(response.statusCode,400,query);assert.equal(response.json().code,'invalid_request');
    }
    for(const limit of [25,50,100]){
      const response=await app.inject('/api/site/articles?sourceId=missing&page=3&limit='+limit);
      assert.equal(response.statusCode,200,response.body);
      assert.deepEqual(response.json(),{items:[],total:0,page:1,limit,pageCount:0});
    }
  }finally{await app.close();}
});

test("anonymous engagement counts visible opens once per half hour and makes likes idempotent",async()=>{
  const {buildApp}=await import("../apps/api/src/app.ts"),{config}=await import("@agidawn/backend/config");
  const app=await buildApp(),site=new URL(config.siteUrl),origin=site.origin;
  try{
    await sql`INSERT INTO sources(id,name,kind) VALUES('engagement-test','Engagement','rss')`;
    const {articleId:id}=await upsertMaterial({sourceId:'engagement-test',title:'Engagement test',url:'https://example.com/engagement',bodyStatus:'pending',via:'fetch'});
    const initial=await app.inject({url:'/api/site/engagement?ids='+id});
    assert.equal(initial.statusCode,200);assert.deepEqual(initial.json().items,[{id,views:0,likes:0,liked:false}]);
    const cookie=String(initial.headers['set-cookie']).split(';')[0]!;
    assert.match(String(initial.headers['set-cookie']),/HttpOnly/);
    const request=(method:'POST'|'PUT'|'DELETE',action:string,identity=cookie)=>app.inject({method,url:`/api/site/items/${id}/${action}`,headers:{host:site.host,origin,cookie:identity,'content-type':'application/json'},payload:{}});
    await app.inject({url:'/api/site/items/'+id});
    assert.equal((await pool.loadReaderList({sourceId:'engagement-test'})).items[0]!.engagement.views,0);
    const views=await Promise.all(Array.from({length:8},()=>request('POST','view')));
    assert.ok(views.every(r=>r.statusCode===200));
    assert.equal((await request('POST','view')).json().views,1);
    await sql`UPDATE article_engagement SET viewed_at=now()-interval '31 minutes' WHERE article_id=${id}`;
    assert.equal((await request('POST','view')).json().views,2);
    await Promise.all(Array.from({length:8},()=>request('PUT','like')));
    assert.deepEqual((await request('PUT','like')).json(),{id,views:2,likes:1,liked:true});
    const second=await app.inject({url:'/api/site/engagement?ids='+id});
    const otherCookie=String(second.headers['set-cookie']).split(';')[0]!;
    assert.equal(second.json().items[0].liked,false);
    assert.equal((await request('PUT','like',otherCookie)).json().likes,2);
    assert.equal((await request('DELETE','like')).json().likes,1);
    assert.equal((await request('DELETE','like')).json().likes,1);
    assert.equal((await pool.loadReaderList({sourceId:'engagement-test'})).items[0]!.engagement.likes,1);
    assert.equal((await app.inject({method:'PUT',url:`/api/site/items/${id}/like`,headers:{host:site.host,origin:'https://elsewhere.example',cookie,'content-type':'application/json'},payload:{}})).statusCode,403);
    assert.equal((await request('PUT','like','')).statusCode,400);
    await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${id}`;
    assert.equal((await request('POST','view')).statusCode,404);
    assert.equal((await request('PUT','like')).statusCode,404);
    assert.deepEqual((await app.inject({url:'/api/site/engagement?ids='+id,headers:{cookie}})).json().items,[]);
  }finally{await app.close();}
});

test("anonymous engagement accepts the SSH-forwarded origin and rejects cross-origin writes",async()=>{
  const {buildApp}=await import("../apps/api/src/app.ts"),{config}=await import("@agidawn/backend/config");
  // SSH forwarding changes only the port; the hostname must stay the configured site host.
  const site=new URL(config.siteUrl),host=`${site.hostname}:8123`,origin=`${site.protocol}//${host}`;
  const app=await buildApp();
  try{
    await sql`INSERT INTO sources(id,name,kind) VALUES('engagement-forwarded','Forwarded engagement','rss')`;
    const {articleId:id}=await upsertMaterial({sourceId:'engagement-forwarded',title:'Forwarded engagement',url:'https://example.com/engagement-forwarded',bodyStatus:'pending',via:'fetch'});
    const initial=await app.inject({url:'/api/site/engagement?ids='+id,headers:{host}});
    assert.equal(initial.statusCode,200);
    const cookie=String(initial.headers['set-cookie']).split(';')[0]!;
    const request=(method:'POST'|'PUT'|'DELETE',action:string,headers:Record<string,string>={})=>app.inject({method,url:`/api/site/items/${id}/${action}`,headers:{host,origin,cookie,'content-type':'application/json','sec-fetch-site':'same-origin',...headers},payload:{}});
    assert.equal((await request('POST','view')).statusCode,200);
    assert.deepEqual((await request('POST','view')).json(),{id,views:1,likes:0,liked:false});
    assert.deepEqual((await request('PUT','like')).json(),{id,views:1,likes:1,liked:true});
    assert.deepEqual((await request('DELETE','like')).json(),{id,views:1,likes:0,liked:false});
    const rejectedHeaders:Record<string,string>[]=[
      {origin:'https://elsewhere.example'},
      {host:'elsewhere.example',origin:'http://elsewhere.example'},
      {origin:site.origin},
      {origin:`${site.protocol}//${site.hostname}:8124`},
      {origin:`${site.protocol==='http:'?'https:':'http:'}//${host}`},
      {origin:'null'},
      {origin:''},
      {origin:'not-an-origin'},
      {'sec-fetch-site':'cross-site'},
      {origin:'https://elsewhere.example','x-forwarded-host':'elsewhere.example','x-forwarded-proto':'https'},
      {origin:`${site.protocol}//${site.hostname}:8124`,'x-forwarded-host':`${site.hostname}:8124`},
    ];
    for(const headers of rejectedHeaders){
      for(const [method,action] of [['POST','view'],['PUT','like'],['DELETE','like']] as const){
        assert.equal((await request(method,action,headers)).statusCode,403);
      }
    }
    assert.deepEqual((await app.inject({url:'/api/site/engagement?ids='+id,headers:{host,cookie}})).json().items,[{id,views:1,likes:0,liked:false}]);
  }finally{await app.close();}
});

test('a second HTTPS origin for anonymous engagement requires the exact configured origin and original host',async()=>{
  const {buildApp}=await import("../apps/api/src/app.ts"),{config}=await import("@agidawn/backend/config");
  const app=await buildApp(),previous=config.engagementExtraOrigin,host='reader.example.org',origin='https://'+host;
  try{
    await sql`INSERT INTO sources(id,name,kind) VALUES('engagement-extra','HTTPS engagement','rss')`;
    const {articleId:id}=await upsertMaterial({sourceId:'engagement-extra',title:'HTTPS engagement',url:'https://example.com/extra',bodyStatus:'pending',via:'fetch'});
    const init=()=>app.inject({url:'/api/site/engagement?ids='+id,headers:{host}});
    const write=(cookie:string,headers:Record<string,string>={},method:'POST'|'PUT'|'DELETE'='POST')=>app.inject({
      url:'/api/site/items/'+id+(method==='POST'?'/view':'/like'),method,payload:{},
      headers:{host,origin,cookie,'content-type':'application/json','sec-fetch-site':'same-origin',...headers},
    });
    assert.equal((await write(String((await init()).headers['set-cookie']).split(';')[0]!)).statusCode,403);
    config.engagementExtraOrigin=origin;
    const initial=await init(),cookie=String(initial.headers['set-cookie']).split(';')[0]!;
    assert.ok(String(initial.headers['set-cookie']).includes('; Secure'));
    const rejectedHeaders:Record<string,string>[]=[
      {origin:'http://'+host},{origin:origin+':8443',host:host+':8443'},
      {origin:origin+'.other.example',host:host+'.other.example'},
      {host:'localhost:4040','x-forwarded-host':host,'x-forwarded-proto':'https'},
      {'sec-fetch-site':'cross-site'},
    ];
    for(const headers of rejectedHeaders)assert.equal((await write(cookie,headers)).statusCode,403);
    assert.equal((await write(cookie)).json().views,1);
    assert.equal((await write(cookie,{},'PUT')).json().liked,true);
    assert.equal((await write(cookie,{},'DELETE')).json().liked,false);
    const site=new URL(config.siteUrl);
    assert.equal((await write(cookie,{host:site.host,origin:site.origin})).statusCode,200);
  }finally{config.engagementExtraOrigin=previous;await app.close();}
});

test('public search preserves 128-char keywords in snippets and centers multi-word hits past clamped summary lines',async()=>{
  const {installModules,serverModules}=await import('@agidawn/backend/modules'),{default:reader}=await import('../modules/reader/server.ts');
  const {matchRanges}=await import('@agidawn/contracts/search');
  const installed=serverModules();installModules([reader]);
  try{
    const sourceId='long-keyword-and-clamped-summary';
    await sql`INSERT INTO sources(id,name,kind) VALUES(${sourceId},'Snippet regression','rss')`;
    const longWord='k'.repeat(128);
    const longSummary=`Leading English context before the very long identifier ${longWord} followed by trailing context that makes the summary exceed one hundred and sixty characters easily.`;
    const {articleId:longId}=await upsertMaterial({sourceId,title:'Long Token Article',excerpt:longSummary,url:'https://example.org/long-token',via:'fetch'});
    await sql`INSERT INTO reader_metadata_translations(article_id,source_title,source_summary,title,summary,status)
      VALUES(${longId},'Long Token Article',${longSummary},'超长关键词测试文章','中文摘要不包含该超长英文标识符。','translated')`;
    const longPage=await pool.loadReaderList({sourceId,q:longWord});
    assert.equal(longPage.total,1);
    const origHit=longPage.items[0]!.matches?.find(hit=>hit.field==='summary'&&hit.language==='original');
    assert.ok(origHit,'original summary match is returned');
    assert.ok(origHit.snippet.includes(longWord),'128-char keyword must not be truncated inside snippet');
    assert.ok(matchRanges(origHit.snippet,[longWord]).length>0,'frontend matchRanges must still match the full 128-char keyword');

    const longZhSummary='这里是一段超过两行显示上限的中文摘要，前半部分讨论模型架构、推理调度、上下文工程、评测基准以及生产部署细节，特意让前八十个汉字都不出现第二个检索词，直到末尾才提到 Rust 内存安全实践。';
    const {articleId:clippedId}=await upsertMaterial({sourceId,title:'Claude Guide',excerpt:'Deep dive into systems engineering and Rust safety.',url:'https://example.org/claude-clipped',via:'fetch'});
    await sql`INSERT INTO reader_metadata_translations(article_id,source_title,source_summary,title,summary,status)
      VALUES(${clippedId},'Claude Guide','Deep dive into systems engineering and Rust safety.','用 Claude 做工程',${longZhSummary},'translated')`;
    const clippedPage=await pool.loadReaderList({sourceId,q:'Claude Rust'});
    assert.equal(clippedPage.total,1);
    const zhSummaryHit=clippedPage.items[0]!.matches?.find(hit=>hit.field==='summary'&&hit.language==='translation');
    assert.ok(zhSummaryHit,'translated summary match is returned');
    assert.ok(zhSummaryHit.snippet.includes('Rust'),'summary snippet centers on the word hidden past line 2');

    // Original summary snippet must focus on the word truly absent from the translated summary (Rust), not repeat Go visible on line 2.
    const zhWithLateGo='这是一段八十多字的中文摘要前半部分，介绍并发模型、调度器设计、队列治理、错误处理与线上性能观测等工程经验，末尾提到 Go 协程实践。';
    const origGoThenRust=`An English summary that starts with Go goroutine scheduling patterns. ${'Additional architecture details without the second keyword. '.repeat(5)}Finally it explains Rust ownership guarantees.`;
    const {articleId:goRustId}=await upsertMaterial({sourceId,title:'Systems Note',excerpt:origGoThenRust,url:'https://example.org/go-rust-focus',via:'fetch'});
    await sql`INSERT INTO reader_metadata_translations(article_id,source_title,source_summary,title,summary,status)
      VALUES(${goRustId},'Systems Note',${origGoThenRust},'系统工程笔记',${zhWithLateGo},'translated')`;
    const goRustPage=await pool.loadReaderList({sourceId,q:'Go Rust'});
    assert.equal(goRustPage.total,1);
    const origGoRustHit=goRustPage.items[0]!.matches?.find(hit=>hit.field==='summary'&&hit.language==='original');
    assert.ok(origGoRustHit,'original summary match is returned for Go Rust');
    assert.ok(origGoRustHit.snippet.includes('Rust'),'original summary snippet must include the truly absent word Rust');

    // Consecutive repeated short matches (3000x '哈') must not bloat the snippet beyond 160 chars.
    await sql`UPDATE sources SET site_fulltext=true WHERE id=${sourceId}`;
    const haBody=`<p>开头说明。${'哈'.repeat(3000)}结尾。</p>`;
    await upsertMaterial({sourceId,title:'Repeated Char Body',url:'https://example.org/repeated-ha',bodyHtml:haBody,bodyText:`开头说明。${'哈'.repeat(3000)}结尾。`,bodyStatus:'ok',via:'fetch'});
    const haPage=await pool.loadReaderList({sourceId,q:'哈'});
    assert.equal(haPage.total,1);
    const haHit=haPage.items[0]!.matches?.find(hit=>hit.field==='body'&&hit.language==='original');
    assert.ok(haHit,'body match is returned for repeated char');
    assert.ok([...haHit.snippet].length<=160,`repeated-char snippet must stay <= 160 chars, got ${[...haHit.snippet].length}`);
  }finally{installModules(installed);}
});
