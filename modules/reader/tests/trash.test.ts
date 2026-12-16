import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import {after,test} from "node:test";
import {stat} from "node:fs/promises";
import sharp from "sharp";
import {buildApp} from "../../../apps/api/src/app.ts";
import {passwordLogin,SESSION_COOKIE,sessionPrincipal} from "@agidawn/backend/admin/auth";
import {config} from "@agidawn/backend/config";
import {excludedEntries,identityKeyFor,tryUpsertMaterial,upsertMaterial} from "@agidawn/backend/content/materials";
import {closeDb,sql} from "@agidawn/backend/db";
import {ingestItems} from "@agidawn/backend/ingest/items";
import {processArticle} from "@agidawn/backend/jobs/content";
import {stopBoss} from "@agidawn/backend/jobs/queue";
import {installModules} from "@agidawn/backend/modules";
import {backupFilesLock} from "@agidawn/backend/operations/backup";
import {recordEngagement} from "@agidawn/backend/operations/engagement";
import {setVisibility} from "@agidawn/backend/operations/editorial";
import {publishArticle} from "@agidawn/backend/publication/publish";
import {archiveSnapshot,assetFile} from "../archive/assets.ts";
import {currentSnapshot} from "../archive/snapshots.ts";
import {createAnnotation} from "../annotations.ts";
import {writeNote} from "../notes.ts";
import {savePosition} from "../positions.ts";
import {indexResearch} from "../research/indexer.ts";
import {addQuestion,readQuestion,updateQuestion} from "../research/questions.ts";
import {asRef} from "../research-links.ts";
import reader from "../server.ts";
import {deletionPreview,moveToTrash,purgeTrash,restoreArticle} from "../trash.ts";

installModules([reader]);
const app=await buildApp();
after(async()=>{await app.close();await stopBoss();await closeDb();});
config.devAdmin=null;
config.adminPassword="test-only-trash-password";
const {token}=await passwordLogin(config.adminPassword,"/admin/reader","test");
const cookie=SESSION_COOKIE+"="+token;
const headers={cookie,"x-csrf-token":(await sessionPrincipal(cookie))!.csrf};
const trash="/api/admin/reader/trash";
const get=(url:string)=>app.inject({url,headers});
const entry=(slug:string)=>({sourceId:"trash",title:"Promotion "+slug,url:"https://example.org/"+slug,bodyText:"Special offer "+slug,via:"fetch"});
const remove=async(id:string)=>moveToTrash(id,{version:(await deletionPreview(id)).version},"test");
await sql`INSERT INTO sources(id,name,kind,site_fulltext) VALUES('trash','Test feed','rss',true)`;

test("private deletion requires session, CSRF and a fresh confirmation; duplicate requests cannot restart the clock",async()=>{
  const input=entry("visibility"),{articleId:id}=await upsertMaterial(input);
  const base="/api/admin/reader/articles/"+id,detail="/api/site/items/"+id;
  const snapshot=(await currentSnapshot(id))!;
  const archive="/api/admin/reader/snapshots/"+snapshot.id;
  const apiPreview=base+"/deletion";
  for(const url of [apiPreview,trash])assert.equal((await app.inject(url)).statusCode,401);
  for(const [method,url] of [["DELETE",base],["POST",base+"/restore"]] as const){
    assert.equal((await app.inject({method,url,payload:{}})).statusCode,401);
    assert.equal((await app.inject({method,url,headers:{cookie},payload:{}})).statusCode,403);
    assert.equal((await app.inject({method,url,headers,payload:{}})).statusCode,400);
  }
  const preview=await get(apiPreview);
  assert.equal(preview.headers["cache-control"],"no-store");
  assert.equal(preview.json().hasNote,false);
  const del=(version:string)=>app.inject({method:"DELETE",url:base,headers,payload:{version}});
  await writeNote(id,{text:"private note",expectedVersion:0},"test");
  assert.equal((await del(preview.json().version)).statusCode,409);
  const noted=(await get(apiPreview)).json();
  assert.equal(noted.hasNote,true);
  assert(!JSON.stringify(noted).includes("private note"));
  await createAnnotation(id,{bodyKey:"a".repeat(64),quote:"offer",start:0,end:5,color:"yellow",note:"private"},"test");
  assert.equal((await del(noted.version)).statusCode,409);
  const confirmed=(await get(apiPreview)).json();
  assert.equal(confirmed.annotations,1);
  assert.equal(confirmed.selectionNotes,1);
  const results=await Promise.all([del(confirmed.version),del(confirmed.version)]);
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,404],results.map(r=>r.body).join(" "));
  const {deletedAt,expiresAt}=results.find(r=>r.statusCode===200)!.json();
  assert.equal(Date.parse(expiresAt)-Date.parse(deletedAt),7*86400000);
  assert.equal((await get(trash)).json().items[0].deletedAt,deletedAt);
  assert.equal((await purgeTrash()).purged,0);
  await publishArticle(id);
  assert.equal((await processArticle(id)).state,"missing");
  const identityKey=identityKeyFor(input);
  assert((await excludedEntries(input.sourceId,[{identityKey}])).has(identityKey));
  assert.equal(await tryUpsertMaterial({...input,title:"Reposted"},sql),null);
  assert.equal((await app.inject(detail)).statusCode,404);
  for(const url of [base,detail,apiPreview,archive,archive+"/export.zip",base+"/note.md",base+"/annotations","/api/admin/content/"+id])
    assert.equal((await get(url)).statusCode,404,url);
  assert.equal((await app.inject({method:"PUT",url:base+"/note",headers,payload:{expectedVersion:1,text:"stale"}})).statusCode,404);
  for(const url of ["/api/site/articles","/api/admin/reader/library","/api/admin/reader/research","/api/admin/content?q=visibility"]){
    const res=await get(url);assert.equal(res.statusCode,200,res.body);assert(!res.body.includes(id),url);
  }
  const restore=()=>app.inject({method:"POST",url:base+"/restore",headers,payload:{deletedAt}});
  const restored=await restore();
  assert.equal(restored.statusCode,200,restored.body);
  assert.equal((await get(detail)).json().title,input.title);
  assert.equal((await get(base)).json().note.text,"private note");
  assert.equal((await get(base+"/annotations")).json().items.length,1);
  assert.equal((await get(archive)).statusCode,200);
  assert.equal((await del(confirmed.version)).statusCode,409);
  await setVisibility(id,{version:0,visibility:"withdrawn",reason:"private only"},"test");
  const next=await remove(id);
  assert.equal((await restore()).statusCode,409,"an old tab cannot undo a later deletion");
  await restoreArticle(id,{deletedAt:next.deletedAt},"test");
  assert.equal((await get(detail)).statusCode,404);
  assert.equal((await get(base)).statusCode,200);
});

test("a concurrent note save and a deletion confirmed without that note cannot both succeed",async()=>{
  const {articleId:id}=await upsertMaterial(entry("race"));
  const {version}=await deletionPreview(id);
  const [saved,deleted]=await Promise.allSettled([
    writeNote(id,{text:"keep this",expectedVersion:0},"test"),
    moveToTrash(id,{version},"test"),
  ]);
  if(saved.status==="fulfilled"){
    assert.equal(deleted.status,"rejected");
    assert.match(deleted.reason.message,/私人记录/);
    assert.equal((await deletionPreview(id)).hasNote,true);
  }else{
    assert.equal(saved.reason.statusCode,404);
    assert.equal(deleted.status,"fulfilled");
    await restoreArticle(id,{deletedAt:deleted.value.deletedAt},"test");
    assert.equal((await deletionPreview(id)).hasNote,false);
  }
});

test("expiry removes only this article, including translations, research links and unshared files; re-ingest stays blocked",async()=>{
  const image=async(background:string)=>{
    const bytes=await sharp({create:{width:24,height:24,channels:3,background}}).png().toBuffer();
    return '<img src="data:image/png;base64,'+bytes.toString("base64")+'">';
  };
  const common=await image("#0c0c0c"),unique=await image("#d5d5d5");
  const question=await addQuestion({question:"exclusivekeyword"},"test");
  await sql`INSERT INTO sources(id,name,kind,site_fulltext,config) VALUES('listing','List','json_list',true,'{"externalIdPath":"id"}')`;
  const input={...entry("exclusivekeyword"),sourceId:"listing",raw:{externalId:"stable1"},bodyHtml:"<p>Special offer exclusivekeyword</p>"+common+unique};
  const {articleId:id}=await upsertMaterial(input);
  const {articleId:other}=await upsertMaterial({...entry("safe"),bodyHtml:"<p>Keep me</p>"+common});
  const snapshot=(await currentSnapshot(id))!,kept=(await currentSnapshot(other))!;
  for(const s of [snapshot,kept])await archiveSnapshot(s.id);
  const assets=await sql`SELECT a.path,sa.asset_key,
    EXISTS(SELECT 1 FROM reader_snapshot_assets sa2 WHERE sa2.snapshot_id=${kept.id} AND sa2.asset_hash=a.hash) AS shared
    FROM reader_snapshot_assets sa JOIN reader_assets a ON sa.asset_hash=a.hash WHERE sa.snapshot_id=${snapshot.id}`;
  assert.equal(assets.length,2);
  const own=assets.find(r=>!r.shared)!,shared=assets.find(r=>r.shared)!;
  const publicImage="/api/reader/articles/"+id+"/assets/"+snapshot.id+"/"+own.asset_key;
  const privateImage="/api/admin/reader/snapshots/"+snapshot.id+"/assets/"+own.asset_key;
  assert.equal((await app.inject(publicImage)).statusCode,200);
  await savePosition(snapshot.id,{expectedVersion:0,anchor:null,offset:0,progress:0.4});
  await writeNote(id,{text:"my note",expectedVersion:0},"test");
  await sql`INSERT INTO reader_state(article_id,starred) VALUES(${id},true)`;
  const mark=await createAnnotation(id,{bodyKey:"b".repeat(64),quote:"offer",start:0,end:5,color:"blue",note:"my comment"},"test");
  await recordEngagement(id,"a".repeat(64),"like");
  await sql`UPDATE reader_translations SET body_html='<p>限时优惠</p>',status='translated',complete=true WHERE article_id=${id}`;
  await sql`INSERT INTO reader_metadata_translations(article_id,source_title,title,status) VALUES(${id},${input.title},'优惠','translated')`;
  await sql`INSERT INTO receipts(logical_key,subject,service,purpose,status,response) VALUES
    ('trash-test',${"article:"+id+"@1"},'llm','translate_body','completed','{"text":"限时优惠"}'),
    ('trash-title',${"article:"+id+"@0"},'llm','translate_metadata','received','{"text":"优惠"}'),
    ('trash-other',${"article:"+other+"@1"},'llm','translate_body','completed','{"text":"其他文章"}'),
    ('trash-check',${"article:"+id+"@1"},'llm','review_body','unknown',NULL)`;
  await indexResearch();
  const workspace=await readQuestion(question.question.id);
  assert.equal(workspace.inbox.length,1);
  const stale=await deletionPreview(id);
  await updateQuestion(question.question.id,{expectedVersion:1,memo:"keep memo",pins:[asRef(workspace.inbox[0]!)]},"test");
  await assert.rejects(moveToTrash(id,{version:stale.version},"test"),/私人记录/);
  const preview=await deletionPreview(id);
  assert.equal(preview.pins,1);assert(preview.starred);
  const {deletedAt}=await remove(id);
  for(const url of [publicImage,privateImage])assert.equal((await get(url)).statusCode,404);
  const hidden=await readQuestion(question.question.id);
  assert.equal(hidden.inbox.length,0);assert.equal(hidden.question.unread,0);assert.deepEqual(hidden.pinned,[null]);
  await restoreArticle(id,{deletedAt},"test");
  assert.equal((await readQuestion(question.question.id)).pinned[0]!.articleId,id);
  assert.equal((await get("/api/site/items/"+id)).json().body.language,"translation");
  await remove(id);
  const [old]=await sql`UPDATE articles SET deleted_at=date_trunc('milliseconds',now()-interval '168 hours') WHERE id=${id} RETURNING deleted_at`;
  await assert.rejects(restoreArticle(id,{deletedAt:old!.deleted_at.toISOString()},"test"),/超过 7 天/);
  assert.equal((await get(trash)).json().items.length,0);
  await sql.begin(async tx=>{
    await tx`SELECT pg_advisory_xact_lock_shared(${backupFilesLock})`;
    assert.deepEqual(await purgeTrash(),{purged:1,removedAssets:0});
    await stat(assetFile(own.path));
  });
  assert.deepEqual(await purgeTrash(),{purged:0,removedAssets:1});
  await assert.rejects(stat(assetFile(own.path)),{code:"ENOENT"});
  await stat(assetFile(shared.path));
  assert.equal((await get("/api/admin/reader/snapshots/"+kept.id+"/export.zip")).statusCode,200);
  assert.equal((await sql`SELECT id FROM articles WHERE id=${id}`).length,0);
  for(const table of ["article_revisions","article_discoveries","reader_snapshots","reader_positions","reader_notes","reader_state","reader_annotations",
    "reader_translations","reader_metadata_translations","publications","publication_reading","pool_search","article_engagement"]){
    assert.equal((await sql`SELECT 1 FROM ${sql(table)} WHERE article_id=${id}`).length,0,table);
  }
  const keys=["article:"+id,"note:"+id,"archive:"+snapshot.id,"mark:"+mark.id,"translation:"+id];
  assert.equal((await sql`SELECT 1 FROM reader_research_index WHERE document_key IN ${sql(keys)}`).length,0);
  const cleaned=await readQuestion(question.question.id);
  assert.equal(cleaned.question.memo,"keep memo");assert.equal(cleaned.question.version,3);assert.deepEqual(cleaned.question.pins,[]);
  assert.equal((await sql`SELECT response FROM receipts WHERE logical_key='trash-test'`)[0]!.response,null);
  const [title]=await sql`SELECT status,response FROM receipts WHERE logical_key='trash-title'`;
  assert.equal(title!.response,null);assert.equal(title!.status,"completed");
  assert.equal((await sql`SELECT response FROM receipts WHERE logical_key='trash-other'`)[0]!.response.text,"其他文章");
  assert.equal((await sql`SELECT status FROM receipts WHERE logical_key='trash-check'`)[0]!.status,"unknown");
  const key=identityKeyFor(input);
  assert((await excludedEntries(input.sourceId,[{identityKey:key}])).has(key));
  assert.equal(await tryUpsertMaterial({...input,url:"https://example.org/renamed"},sql),null);
  assert.equal((await ingestItems({sourceId:input.sourceId,items:[{url:input.url,title:"Again"}]})).created,0);
  assert.equal((await sql`SELECT 1 FROM articles WHERE identity_key=${key}`).length,0);
  assert.equal((await sql`SELECT 1 FROM audit_log WHERE subject=${"content:"+id} AND action='content.purge'`).length,1);
});
