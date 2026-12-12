// Opt in with the isolated database runner. This file is outside the normal *.test.ts glob.
import './setup.ts';
import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {sql,closeDb} from '@agidawn/backend/db';
import {storedMaterials} from '@agidawn/backend/content/capture';
import {installModules,materialRepresentationHash} from '@agidawn/backend/modules';
import {getBoss,stopBoss} from '@agidawn/backend/jobs/queue';
import {loadReaderList} from '@agidawn/backend/publication/pool';
import {loadItemDetail} from '@agidawn/backend/publication/detail';
import {refreshReading} from '@agidawn/backend/publication/reading-projection';
import reader from '../modules/reader/server.ts';
import {research} from '../modules/reader/research/search.ts';
import {researchFingerprint} from '../modules/reader/research/documents.ts';
import {exportSnapshot} from '../modules/reader/archive/export.ts';
import {bodyFragments,splitFragments} from '../modules/reader/research/passages.ts';
import {readerStatus} from '../scripts/reader-status.ts';

installModules([reader]);
before(async()=>{
  assert.match(sql.options.database,/_f\d+_(test|ci)$/,'use the tests/databases.ts runner with a disposable template');
  assert.equal((await sql`SELECT 1 FROM articles LIMIT 1`).length,0,'use an empty template');
  await getBoss();
  await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES ('bench','Example Lab','rss',true)`;
});
after(async()=>{await stopBoss();await closeDb();});

// Keep the data distribution stable across runs. Every 100th article has the search term,
// and each article links to the preceding one. The fixture contains no downloaded content.
async function grow(start:number,size:number){
  for(let first=start;first<=size;first+=200){
    const last=Math.min(size,first+199);
    await sql.begin(async tx=>{
      const ids=await tx<{id:string}[]>`
        WITH sample AS (SELECT n,'https://bench.example/'||n AS url,
            '2026-01-01 UTC'::timestamptz + n*interval '1 minute' AS at,
            '试验 '||n||CASE WHEN n%100=0 THEN ' checkpoint 检查点' ELSE ' context' END||
            repeat(' Testing a reproducible environment. 本次测试记录任务进展。',10) AS body
          FROM generate_series(${first}::int,${last}::int) n)
        INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,body_status,
          body_revision,body_text,body_html,processing_state)
        SELECT 'bench-'||n,'bench','url:'||url,url,'Experiment '||n,at,at,'ok',1,body,
          '<p>'||body||'</p><p><a href="https://bench.example/'||(n-1)||'">Previous experiment</a></p>','analyzed'
        FROM sample RETURNING id`;
      const keys=ids.map(row=>row.id);
      await tx`INSERT INTO publications(article_id,source_id,channel,title,url,discovered_at,timeline_at,sort_at,eligible,visibility,body_mode)
        SELECT id,source_id,'news',title,url,discovered_at,timeline_at,timeline_at,true,'public','full'
        FROM articles WHERE id=ANY(${keys}::text[])`;
      const materials=await storedMaterials(tx,keys);
      const entries=materials.map(m=>({id:m.articleId,article_id:m.articleId,body_revision:m.bodyRevision,
        representation_hash:materialRepresentationHash(m),status:'complete',data:tx.json(m as never)}));
      await tx`INSERT INTO reader_snapshots ${tx(entries)}`;
      const index=materials.map((m,i)=>({id:m.articleId,stamp:entries[i]!.representation_hash,parts:splitFragments(bodyFragments(m.bodyHtml))}));
      await tx`INSERT INTO reader_research_index(document_key,fingerprint,passages)
        SELECT 'archive:'||id,${researchFingerprint(tx`stamp`)},parts
        FROM jsonb_to_recordset(${tx.json(index as never)}) AS entry(id text,stamp text,parts jsonb)`;
      for(const {id} of ids)await refreshReading(tx,id);
    });
  }
  for(const table of ['articles','publications','reader_snapshots','publication_reading','reader_research_index']){
    await sql`ANALYZE ${sql(table)}`;
  }
}

async function measure(run:()=>Promise<void>){
  await run();
  const times:number[]=[];
  for(let i=0;i<5;i++){
    const start=performance.now();
    await run();
    times.push(Math.round((performance.now()-start)*10)/10);
  }
  times.sort((a,b)=>a-b);
  return {medianMs:times[2],maxMs:times[4]};
}

let count=0;
for(const size of [1000,10000,50000])test(size+' synthetic reader articles',async t=>{
  await grow(count+1,size);
  count=size;
  const cases={
    firstPage:async()=>{
      const page=await loadReaderList({});
      assert.equal(page.total,size);assert.equal(page.items[0]?.id,'bench-'+size);
    },
    lastPage:async()=>{
      const page=await loadReaderList({page:size/25,limit:25});
      assert.equal(page.items.length,25);assert.equal(page.items.at(-1)?.id,'bench-1');
    },
    keyword:async()=>{assert.equal((await loadReaderList({q:'checkpoint 检查点'})).total,size/100);},
    references:async()=>{
      const article=await loadItemDetail('bench-2');
      assert.equal(article.kind,'found');
      assert.equal(article.item.references.incoming[0]?.id,'bench-3');
      assert.equal(article.item.references.outgoing[0]?.id,'bench-1');
    },
    researchText:async()=>{
      const result=await research({question:'checkpoint',scope:'articles'});
      assert.equal(result.model,'absent');
      assert.equal(result.items.length,Math.min(30,size/100));
    },
    observation:async()=>{
      const report=await readerStatus();
      assert.equal(report.archives.complete,size);assert.equal(report.archives.unmatched,0);
    },
    exportZip:async()=>{
      const archive=await exportSnapshot('bench-2');
      let bytes=0;
      for await(const chunk of archive.stream)bytes+=chunk.length;
      assert.ok(bytes>0);
    },
  };
  for(const [name,run] of Object.entries(cases))t.diagnostic(JSON.stringify({size,name,...await measure(run)}));
  t.diagnostic(JSON.stringify({size,peakProcessKiB:process.resourceUsage().maxRSS}));
});
