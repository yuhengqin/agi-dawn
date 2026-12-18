import assert from "node:assert/strict";
import {test} from "node:test";
import {chromium,webkit,expect} from "./browser.ts";
import {fakeApi,feedItem,FIXTURE_AT,itemDetail,readerPage,startWebServer,toastIcon,visit,type WebServer} from "./web-server.ts";
import {ADMIN_SESSION_ENDED} from "@agidawn/contracts/admin";
import {passageBodyKey} from "@agidawn/contracts/passage-key";
import type {DataRouter} from "react-router";
import type {SavedReaderView,ReaderPosition,PassageAnnotation} from "../../../modules/reader/contracts.ts";

test("only the owner can confirm article deletion, review a conflict and restore from the trash",async()=>{
  const browser=await chromium.launch();
  const id="trash-flow",base="/api/admin/reader/articles/"+id,trash="/api/admin/reader/trash";
  const title="课程限时优惠",source="Fixture";
  const others=Array.from({length:26},(_,i)=>feedItem({id:"course-"+i,title:"课程 "+i}));
  const deletedAt="2026-12-01T18:30:00.000Z",expiresAt="2026-12-08T18:30:00.000Z";
  let trashed=false,attempts=0,previews=0,signedIn=false,failedLoad=false,restores=0;
  const restoreGate=Promise.withResolvers<void>(),lateRestore=Promise.withResolvers<void>();
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==="/api/site/articles")return readerPage(trashed?others:[...others,feedItem({id,title})],url);
    if(url.pathname==="/api/site/sources"||url.pathname==="/api/site/categories")return {items:[]};
    if(url.pathname==="/api/site/topics")return {topics:[]};
    if(url.pathname==="/api/site/items/"+id&&!trashed)return itemDetail({id,title,bodyHtml:null});
    if(url.pathname==="/api/auth/session")return {authenticated:signedIn};
    if(!url.pathname.startsWith("/api/admin/"))return;
    if(!signedIn){res.statusCode=401;return {};}
    if(url.pathname==="/api/admin/me")return {name:"Owner",csrf:"fixture"};
    if(url.pathname===trash)return {items:trashed?[{id,title,source,deletedAt,expiresAt}]:[]};
    if(url.pathname===base+"/deletion"){
      previews++;
      return {title,source,version:String(previews),hasNote:previews>2,starred:previews>1,annotations:previews>2?2:0,selectionNotes:previews>2?1:0,pins:previews>2?1:0};
    }
    if(url.pathname===base&&req.method==="GET"){
      if(!failedLoad){failedLoad=true;res.statusCode=503;return {};}
      return {state:{starred:false,status:"to-read",version:0},note:{text:"",version:0}};
    }
    if(url.pathname===base+"/note"&&req.method==="PUT"){res.statusCode=503;return {};}
    if(req.method==="DELETE"||req.method==="POST"){
      assert.equal(req.headers["x-csrf-token"],"fixture");
      let payload="";for await(const part of req)payload+=part;
      if(url.pathname===base){
        assert.equal(req.method,"DELETE");attempts++;
        assert.deepEqual(JSON.parse(payload),{version:String(previews)});
        if(attempts===1){res.statusCode=409;return {detail:"私人记录已变化，请重新核对。"};}
        trashed=true;return {deletedAt,expiresAt};
      }
      if(url.pathname===base+"/restore"){
        assert.deepEqual(JSON.parse(payload),{deletedAt});
        if(++restores===2){await restoreGate.promise;res.statusCode=503;return {};}
        if(restores===4)await lateRestore.promise;
        trashed=false;return {id,visible:true};
      }
    }
  }));
  try{
    const page=await browser.newPage({viewport:{width:1280,height:800},reducedMotion:"no-preference"});
    const url=web.origin+"/items/"+id;
    const trigger=page.getByRole("button",{name:"删除文章",exact:true});
    const session=page.waitForResponse(r=>r.url().endsWith("/api/auth/session"));
    await visit(page,url);await session;
    await expect(trigger).toHaveCount(0);assert.equal(previews,0);
    await expect(page.getByText(/私人阅读工具加载失败/)).toHaveCount(0);
    signedIn=true;await visit(page,url);
    await page.getByRole("button",{name:"重试加载"}).click();
    const dialog=page.getByRole("dialog",{name:/移入回收站/});
    const move=dialog.getByRole("button",{name:"移入回收站",exact:true});
    const confirm=dialog.getByRole("button",{name:"仍要删除",exact:true});
    const warning=dialog.getByRole("alert");
    await page.getByRole("button",{name:"打开文章笔记",exact:true}).click();
    const draft=page.getByRole("textbox",{name:"文章笔记"});
    await draft.fill("未保存的笔记");
    await page.getByRole("dialog",{name:"文章笔记"}).getByRole("button",{name:"关闭",exact:true}).click();
    await trigger.click();await expect(dialog).toContainText("未保存");await expect(move).toBeDisabled();
    await page.keyboard.press("Escape");assert.equal(previews,0);
    await page.getByRole("button",{name:/打开文章笔记/}).click();
    await expect(draft).toHaveValue("未保存的笔记");await draft.fill("");
    await page.getByRole("button",{name:"查看差异"}).click();
    await expect(page.getByRole("button",{name:"查看差异"})).toHaveCount(0);
    await expect(page.getByRole("status",{name:"操作提示"})).toBeEmpty();
    await page.getByRole("dialog",{name:"文章笔记"}).getByRole("button",{name:"关闭",exact:true}).click();
    await trigger.focus();await page.keyboard.press("Enter");
    await expect(dialog).toContainText("7 天");await expect(move).toBeEnabled();
    await expect(dialog).not.toContainText(title);await expect(dialog).not.toContainText(source);
    await expect(warning).toHaveCount(0);
    await expect(dialog.getByRole("button",{name:"取消"})).toBeFocused();
    await page.keyboard.press("Shift+Tab");await expect(move).toBeFocused();
    await page.keyboard.press("Escape");await expect(trigger).toBeFocused();assert.equal(attempts,0);
    await trigger.click();await expect(warning).toContainText("已收藏");
    await expect(dialog.getByRole("button",{name:"取消"})).toBeFocused();
    await confirm.click();
    await expect(warning).toContainText("重新核对");await expect(move).toBeDisabled();
    await dialog.getByRole("button",{name:"重新核对"}).click();
    await expect(warning).toContainText("文章笔记");await expect(warning).toContainText("2 处划线");
    await expect(warning).toContainText("1 条选区笔记");await expect(warning).toContainText("1 条专题摘录");
    await expect(dialog).toContainText("独立的专题笔记会保留");
    await expect(dialog).not.toContainText(title);await expect(dialog).not.toContainText(source);
    await confirm.click();
    await expect(page).toHaveURL(web.origin+"/");
    await expect(page.getByRole("status",{name:"文章分页信息"})).toContainText("共 26 篇");
    await expect(page.getByRole("status",{name:"操作提示"})).toContainText("文章已移入回收站，7 天内可恢复");
    await visit(page,web.origin+"/admin/reader/trash");
    await expect(page.getByRole("heading",{name:"文章回收站"})).toBeVisible();
    await expect(page.getByText(/2026-12-09 02:30/)).toBeVisible();
    await page.reload();
    await page.getByRole("button",{name:/恢复《课程/}).click();
    await expect(page.getByText("回收站为空。")).toBeVisible();
    const success=await toastIcon(page,"文章已恢复").innerHTML();
    await page.getByRole("link",{name:"查看文章",exact:true}).click();
    await expect(page).toHaveURL(url);await expect(trigger).toBeVisible();
    signedIn=false;await trigger.click();await expect(trigger).toHaveCount(0);
    await expect(dialog).toHaveCount(0);assert.equal(attempts,2);

    signedIn=true;
    const list=web.origin+"/?"+new URLSearchParams({q:"课程",page:"2"});
    await visit(page,list);
    const entry=page.getByRole("link",{name:title,exact:true});
    await entry.click();
    await expect(trigger).toBeVisible();
    await page.getByRole("link",{name:"跳到正文",exact:true}).press("Enter");
    await expect(page).toHaveURL(/#main$/);
    await trigger.click();await confirm.click();
    await expect(page).toHaveURL(list);
    await expect(page.getByRole("link",{name:"课程 25",exact:true})).toBeVisible();
    await expect(entry).toHaveCount(0);
    const toast=page.getByRole("status",{name:"操作提示"});
    const removed=await toastIcon(page,"文章已移入回收站").innerHTML();
    const undo=toast.getByRole("button",{name:"撤销"});
    await undo.press("Enter");
    const loading=toastIcon(page,"正在恢复文章…");
    await expect(loading).toBeVisible();await expect(toast).not.toContainText("已移入回收站");
    await expect(toast.locator("button, a")).toHaveCount(0);
    await expect.poll(()=>loading.evaluate(el=>el.getAnimations().some(a=>a.playState==="running"))).toBe(true);
    await page.emulateMedia({reducedMotion:"reduce"});
    await expect.poll(()=>loading.evaluate(el=>el.getAnimations().length)).toBe(0);
    await expect(loading).toBeVisible();
    await page.keyboard.press("Enter");await expect.poll(()=>restores).toBe(2);
    restoreGate.resolve();
    const failed=await toastIcon(page,"暂时无法确认恢复结果").innerHTML();
    assert.notEqual(failed,removed);
    await expect(toast.getByRole("button",{name:"关闭提示"})).toBeVisible();
    await toast.getByRole("button",{name:"重试"}).click();
    const restored=await toastIcon(page,"文章已恢复").innerHTML();
    assert.equal(restored,success);assert.notEqual(restored,removed);assert.notEqual(restored,failed);
    await expect(entry).toBeVisible();await expect(toast.getByRole("link",{name:"查看文章"})).toHaveAttribute("href","/items/"+id);
    await toast.getByRole("button",{name:"关闭提示"}).click();
    await expect(toast).toBeEmpty();assert.equal(restores,3);
    await entry.click();await trigger.click();await confirm.click();await expect(page).toHaveURL(list);
    await toast.getByRole("button",{name:"撤销"}).click();await expect.poll(()=>restores).toBe(4);
    await page.evaluate(type=>window.dispatchEvent(new Event(type)),ADMIN_SESSION_ENDED);
    await expect(toast).toBeEmpty();lateRestore.resolve();await page.waitForLoadState("networkidle");
    await expect(toast).toBeEmpty();await expect(entry).toHaveCount(0);
  }finally{lateRestore.resolve();restoreGate.resolve();await browser.close();await web.stop();}
});

test('a selected passage can be annotated privately and shared with a reader at the same passage',async()=>{
  const browser=await chromium.launch();
  let web:WebServer|undefined;
  const id='excerpt-flow',base='/api/admin/reader/articles/'+id;
  const marks=new Map<string,{id:string;bodyKey:string;start:number;end:number;quote:string;color:string;note:string;version:number}>();
  let signedIn=true,html='<p>引言与<strong>重复文字</strong>。</p>'+'<p>阅读上下文。</p>'.repeat(28)+'<p>这里是<strong>重复文字</strong>的后半段。</p>';
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/items/'+id)return itemDetail({id,title:'选区验收',bodyHtml:html});
      if(url.pathname==='/api/auth/session')return {authenticated:signedIn&&!!req.headers.cookie};
      if(url.pathname.startsWith('/api/admin/')){
        if(!signedIn||!req.headers.cookie){res.statusCode=401;return {};}
        if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'fixture'};
        if(url.pathname===base)return {state:{starred:false,status:'to-read',version:0},note:{text:'',version:0}};
        if(url.pathname==='/api/admin/reader/library')return {items:[{id,title:'选区验收',source:'Fixture',category:null,topicSlugs:[],
          classificationVersion:0,state:{starred:false,status:'to-read',version:0},note:null,annotationCount:marks.size,annotationUpdatedAt:null,matches:[]}],
          filters:{sources:[],categories:[],topics:[]},nextCursor:null};
        if(url.pathname==='/api/admin/reader/views')return {items:[]};
        if(!url.pathname.startsWith(base+'/annotations'))return;
        if(req.method==='GET')return {items:[...marks.values()],currentBodyKey:url.searchParams.get('location')?marks.get('one')?.bodyKey:undefined};
        assert.equal(req.headers['x-csrf-token'],'fixture');
        let body='';for await(const part of req)body+=part;
        const data=JSON.parse(body);
        if(req.method==='POST'){const mark={...data,id:'one',version:1};marks.set(mark.id,mark);return mark;}
        const prev=marks.get('one');
        if(data.expectedVersion!==prev?.version){res.statusCode=409;return {detail:'版本冲突'};}
        if(req.method==='PATCH'){const next={...prev!,color:data.color,note:data.note,version:prev!.version+1};marks.set('one',next);return next;}
        if(req.method==='DELETE'){marks.delete('one');return {deleted:true};}
      }
    }));
    const owner=await browser.newContext({viewport:{width:1360,height:820},permissions:['clipboard-read','clipboard-write']});
    await owner.addCookies([{name:'testowner',value:'1',url:web.origin}]);
    const page=await owner.newPage(),url=web.origin+'/items/'+id;
    const paragraph=page.getByRole('region',{name:'文章正文'}).locator('p').last();
    const select=async()=>{
      await paragraph.scrollIntoViewIfNeeded();
      await paragraph.evaluate(el=>{
        const range=new Range();range.setStart(el.firstChild!,2);range.setEnd(el.querySelector('strong')!.nextSibling!,3);
        const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);
      });
    };
    await visit(page,url+'?q=重复');await expect(page.getByRole('button',{name:'编辑笔记',exact:true})).toBeVisible();
    await select();
    const menu=page.getByRole('group',{name:'选中文字操作'});
    await expect(menu).toBeVisible();
    await menu.getByRole('button',{name:'黄色高亮',exact:true}).click();
    await expect.poll(()=>marks.size).toBe(1);
    await expect(page.getByRole('status').filter({hasText:'划线已保存'})).toHaveCount(1);
    await paragraph.locator('strong').click();
    await menu.getByRole('button',{name:'更多操作',exact:true}).click();
    await expect(page.getByRole('menuitem',{name:'删除划线',exact:true})).toBeVisible();
    await menu.getByRole('button',{name:'蓝色下划线',exact:true}).click();
    await expect(page.getByRole('status',{name:'操作提示'})).not.toContainText('划线样式已更新');
    await expect.poll(()=>marks.get('one')?.color).toBe('blue');
    await paragraph.locator('strong').click();await menu.getByRole('button',{name:'笔记',exact:true}).click();
    const note=page.getByRole('dialog',{name:'选区笔记'});
    await note.getByLabel('笔记内容').fill('只有站主可见的想法');await note.getByRole('button',{name:'立即保存'}).click();
    await expect(page.getByRole('status',{name:'操作提示'}).getByText('已保存',{exact:true})).toBeVisible();
    await expect.poll(()=>marks.get('one')?.note).toBe('只有站主可见的想法');
    await expect(note.locator('.note-window-status')).toHaveText("已同步");
    await note.getByRole('button',{name:'关闭',exact:true}).click();
    await page.reload();await page.evaluate(()=>scrollTo(0,0));
    const shortcut=page.getByRole('button',{name:'笔记（1 处划线）',exact:true});
    await expect(shortcut).toBeInViewport();await shortcut.focus();await page.keyboard.press('Enter');
    const list=page.getByRole('dialog',{name:'本文划线与笔记'});
    await expect(list.getByText('只有站主可见的想法',{exact:true})).toBeVisible();
    await list.getByRole('button',{name:'定位原文'}).click();
    await expect(paragraph).toBeInViewport();await expect(list).toBeVisible();
    await list.getByRole('button',{name:'关闭',exact:true}).click();
    await paragraph.locator('strong').click();
    const peek=page.getByRole('dialog',{name:'选区笔记预览'});
    await expect(peek.getByText('只有站主可见的想法',{exact:true})).toBeVisible();
    await peek.getByRole('button',{name:'编辑笔记',exact:true}).click();
    await note.getByRole('button',{name:'更多操作',exact:true}).click();
    await page.getByRole('menuitem',{name:'删除划线和笔记',exact:true}).click();
    const confirm=page.getByRole('dialog',{name:'删除划线和笔记'});
    await expect(confirm.getByText('只有站主可见的想法',{exact:true})).toBeVisible();
    await expect(confirm.getByRole('button',{name:'展开笔记',exact:true})).toHaveCount(0);
    await confirm.getByRole('button',{name:'取消'}).click();
    await expect(note.getByLabel('笔记内容')).toHaveValue('只有站主可见的想法');
    const original=marks.get('one')!;marks.set('one',{...original,color:'pink',note:'另一窗口修改',version:original.version+1});
    await note.getByLabel('笔记内容').fill('保留当前草稿');
    await page.keyboard.press('Escape');
    await expect(note).toBeVisible();
    await note.getByRole('button',{name:'关闭',exact:true}).click();
    await expect(note.getByRole('alert')).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(true);
    await note.getByRole('button',{name:'重新载入'}).click();await expect(note.getByText('另一窗口修改',{exact:true})).toBeVisible();
    await expect(note.getByLabel('笔记内容')).toHaveValue('保留当前草稿');
    await note.getByLabel('笔记内容').press('Control+s');
    assert.equal(marks.get('one')?.note,'另一窗口修改');
    await note.getByRole('button',{name:'用当前草稿覆盖'}).click();
    await expect(note.getByText("已同步",{exact:true})).toBeVisible();
    await note.getByRole('button',{name:'关闭',exact:true}).click();await expect(note).toHaveCount(0);
    assert.equal(marks.get('one')?.color,'pink');
    await page.locator('#private-tools').getByRole('link',{name:'笔记回顾',exact:true}).click();
    await expect(page.getByRole('heading',{name:'私人笔记回顾'})).toBeVisible();
    await page.getByText('划线与选区笔记（1）',{exact:true}).click();
    await expect(page.getByText('保留当前草稿',{exact:true})).toBeVisible();
    await page.getByRole('link',{name:'定位原文'}).click();await expect(paragraph).toBeInViewport();
    await expect.poll(()=>page.evaluate(()=>CSS.highlights.get('passage-shared')?.size??0)).toBeGreaterThan(0);
    await select();await menu.getByRole('button',{name:'更多操作',exact:true}).click();
    await page.getByRole('menuitem',{name:'分享摘录',exact:true}).click();
    const share=page.getByRole('dialog',{name:'分享这段文字'});
    await expect(share.locator('blockquote')).toHaveText('是重复文字的后半');
    await share.getByRole('button',{name:'复制链接'}).click();
    const copied=share.getByRole('status',{name:'操作提示'}).getByText('链接已复制',{exact:true});
    await expect(copied).toBeInViewport({ratio:1});
    await expect.poll(()=>copied.evaluate(el=>{
      const rect=el.parentElement!.getBoundingClientRect();
      return Math.abs(rect.top-24)<1&&Math.abs(rect.left+rect.width/2-innerWidth/2)<1;
    })).toBe(true);
    await expect(share.getByRole('button',{name:'复制链接'})).toBeFocused();
    const link=await page.evaluate(()=>navigator.clipboard.readText());
    assert(link.startsWith(url+'#'));assert(!link.includes('?q='));
    await share.getByRole('button',{name:'分享图'}).click();
    await expect(share.getByRole('img',{name:'摘录分享图'})).toBeVisible();
    const download=page.waitForEvent('download');await share.getByRole('link',{name:'保存图片'}).click();
    assert((await download).suggestedFilename().endsWith('.png'));
    await page.keyboard.press('Escape');await expect(share).toHaveCount(0);
    const guest=await browser.newPage({viewport:{width:1024,height:680}});
    await visit(guest,link);await expect.poll(()=>guest.evaluate(()=>scrollY)).toBeGreaterThan(200);
    assert(!(await guest.content()).includes('保留当前草稿'));
    await expect(guest.getByRole('button',{name:/^笔记/})).toHaveCount(0);
    await select();await menu.getByRole('button',{name:'笔记',exact:true}).click();
    await note.getByRole('button',{name:'更多操作',exact:true}).click();
    await page.getByRole('menuitem',{name:'仅删除笔记（保留划线）'}).click();
    await page.getByRole('dialog',{name:'仅删除笔记',exact:true}).getByRole('button',{name:'确认删除'}).click();
    await expect(page.getByRole('status').filter({hasText:'已清除笔记'})).toBeVisible();
    await note.getByRole('button',{name:'关闭',exact:true}).click();
    assert.equal(marks.size,1);assert.equal(marks.get('one')?.note,'');
    await paragraph.locator('strong').click();await menu.getByRole('button',{name:'更多操作',exact:true}).click();
    await page.getByRole('menuitem',{name:'删除划线',exact:true}).click();
    await page.getByRole('dialog',{name:'删除划线',exact:true}).getByRole('button',{name:'确认删除'}).click();
    await expect(page.getByRole('status').filter({hasText:'划线已删除'})).toBeInViewport();assert.equal(marks.size,0);
    await select();await menu.getByRole('button',{name:'笔记',exact:true}).click();
    await note.getByLabel('笔记内容').fill('随划线一起删除');await note.getByLabel('笔记内容').press('Control+Enter');
    await expect(note).toHaveCount(0);await expect(page.getByRole("status",{name:"操作提示"})).toContainText("已为您自动保存");
    await paragraph.locator('strong').click();await peek.getByRole('button',{name:'编辑笔记',exact:true}).click();
    await note.getByLabel('笔记内容').fill('另一窗口删除时保留的草稿');
    await note.getByRole('button',{name:'更多操作',exact:true}).click();
    await page.getByRole('menuitem',{name:'删除划线和笔记'}).click();
    await page.waitForTimeout(1100);assert.equal(marks.get('one')?.note,'随划线一起删除');
    marks.delete('one');
    await confirm.getByRole('button',{name:'确认删除'}).click();await expect(confirm.getByRole('alert')).toBeVisible();
    await confirm.getByRole('button',{name:'重新载入'}).click();
    await expect(note.getByLabel('笔记内容')).toHaveValue('另一窗口删除时保留的草稿');
    await expect(note.getByText('这段选文目前没有划线。')).toBeVisible();
    await note.getByRole('button',{name:'重新创建划线并保存'}).click();
    await expect(note.getByText("已同步",{exact:true})).toBeVisible();
    await note.getByRole('button',{name:'关闭',exact:true}).click();
    await expect(note).toHaveCount(0);await paragraph.locator('strong').click();
    await peek.getByRole('button',{name:'删除',exact:true}).click();await confirm.getByRole('button',{name:'确认删除'}).click();
    await expect(page.getByRole('status').filter({hasText:'划线及笔记已删除'})).toBeInViewport();assert.equal(marks.size,0);
    await select();await menu.getByRole('button',{name:'笔记',exact:true}).click();await note.getByLabel('笔记内容').fill('保留当前草稿');
    signedIn=false;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await expect(note).toHaveCount(0);assert(!(await page.content()).includes('保留当前草稿'));
    html='<p>换版后的正文。</p>';await guest.reload();
    await expect(guest.getByRole('region',{name:'文章正文'})).toHaveText('换版后的正文。');
    assert(!(await guest.content()).includes('重复文字的后半'));
  }finally{await browser.close();await web?.stop();}
});

async function passageNoteFixture(){
  const id="passage-autosave",base="/api/admin/reader/articles/"+id;
  const session={active:true,csrf:"fixture-selection-secret"};
  const request={wait:Promise.resolve(),read:Promise.resolve(),fail:false,wrongQuote:false,html:"<p>同一段引文。</p><p>同一段引文。</p>"};
  const writes:{method:string;path:string;note?:string;expectedVersion?:number}[]=[];
  const marks:PassageAnnotation[]=[];
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    const path=url.pathname;
    if(path==="/api/site/items/"+id)return itemDetail({id,title:"选区自动保存",bodyHtml:request.html});
    if(path==="/api/auth/session")return {authenticated:session.active};
    if(!path.startsWith("/api/admin/"))return;
    if(!session.active){res.statusCode=401;return {};}
    if(path==="/api/admin/me")return {name:"Owner",csrf:session.csrf};
    if(path===base)return {state:{starred:false,status:"reading",version:0},note:{text:"独立整篇笔记",version:1}};
    if(!path.startsWith(base+"/annotations"))return;
    if(req.method==="GET"){await request.read;return {items:marks};}
    assert.equal(req.headers["x-csrf-token"],session.csrf);
    let raw="";for await(const chunk of req)raw+=chunk;
    const data=JSON.parse(raw),{note,expectedVersion}=data;
    writes.push({method:req.method!,path:path.slice(base.length),note,expectedVersion});
    await request.wait;
    if(request.fail){res.statusCode=503;return {};}
    if(req.method==="POST"){
      if(marks.some(m=>m.bodyKey===data.bodyKey&&m.start===data.start&&m.end===data.end)){res.statusCode=409;return {};}
      const mark={...data,id:"mark-"+writes.length,version:1};
      marks.push(mark);
      return request.wrongQuote?{...mark,quote:"其他位置"}:mark;
    }
    const previous=marks.find(m=>path===base+"/annotations/"+m.id);
    if(!previous||previous.version!==expectedVersion){res.statusCode=409;return {};}
    if(req.method==="DELETE"){
      marks.splice(marks.indexOf(previous),1);
      return {deleted:true};
    }
    assert.equal(req.method,"PATCH");
    previous.note=note;previous.color=data.color;previous.version++;
    return previous;
  }));
  const browser=await chromium.launch(),context=await browser.newContext({viewport:{width:1024,height:720}});
  const open=async()=>{
    const page=await context.newPage();
    await visit(page,web.origin+"/items/"+id);
    const trigger=page.getByRole("button",{name:/^笔记/});
    await expect(trigger).toBeVisible();
    const dialog=page.getByRole("dialog",{name:"选区笔记"});
    const button=(name:string)=>dialog.getByRole("button",{name,exact:true});
    const field=dialog.getByLabel("笔记内容");
    const select=async(index=0)=>{
      await page.getByRole("region",{name:"文章正文"}).locator("p").nth(index).evaluate(el=>{
        const range=new Range();range.selectNodeContents(el.firstChild!);
        const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);
      });
      await page.getByRole("group",{name:"选中文字操作"}).getByRole("button",{name:"笔记",exact:true}).click();
      await expect(field).toBeFocused();
    };
    return {page,trigger,dialog,button,field,select};
  };
  return {open,writes,session,request,marks,async stop(){await browser.close();await web.stop();}};
}

test("passage deletion identifies the affected content, expands long previews and preserves drafts until confirmed",async()=>{
  const fixture=await passageNoteFixture();
  const {request,marks,writes}=fixture;
  const quote="用于核对长划线摘录的选区文字。".repeat(18);
  const savedNote="需要核对的已保存笔记内容，包含用户自己的思考。\n".repeat(35);
  request.html=`<p>${quote}</p>`;
  try{
    const {page,dialog,button,field,select}=await fixture.open();
    await page.clock.install();await select();
    await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+2000)));
    await field.fill(savedNote);await button("立即保存").click();
    await expect(dialog.locator(".note-window-status")).toHaveText("已同步");
    const menu=async(name:string)=>{
      await button("更多操作").click();
      await page.getByRole("menuitem",{name,exact:true}).click();
    };
    const remove=page.getByRole("dialog",{name:"删除划线和笔记",exact:true});
    await menu("删除划线和笔记");
    await expect(remove.getByRole("button",{name:"取消"})).toBeFocused();
    assert.deepEqual(await remove.getByRole("heading",{level:3}).allTextContents(),["笔记内容","划线摘录"]);
    const noteText=remove.getByText(savedNote.trim(),{exact:true});
    const quoteText=remove.locator("blockquote");
    await expect(quoteText).toHaveText(quote);
    const noteHeight=(await noteText.boundingBox())!.height;
    const quoteHeight=(await quoteText.boundingBox())!.height;
    await remove.getByRole("button",{name:"展开笔记",exact:true}).click();
    await expect(remove.getByRole("button",{name:"收起笔记",exact:true})).toHaveAttribute("aria-expanded","true");
    assert.ok((await noteText.boundingBox())!.height>noteHeight);
    await remove.getByRole("button",{name:"收起笔记",exact:true}).click();
    await remove.getByRole("button",{name:"展开引文",exact:true}).click();
    assert.ok((await quoteText.boundingBox())!.height>quoteHeight);
    await page.setViewportSize({width:1024,height:519});
    await remove.getByRole("button",{name:"展开笔记",exact:true}).click();
    await expect(remove.getByText(/删除后无法撤销/)).toBeInViewport({ratio:1});
    await expect(remove.getByRole("button",{name:"确认删除"})).toBeInViewport({ratio:1});
    await page.keyboard.press("Escape");
    await expect(field).toBeFocused();
    assert.equal(writes.length,1);
    await page.getByRole("button",{name:"主题切换",exact:true}).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme","dark");

    const only=page.getByRole("dialog",{name:"仅删除笔记",exact:true});
    await field.fill("未保存的修改需要保留");
    await menu("仅删除笔记（保留划线）");
    await expect(only.getByText("未保存的修改需要保留",{exact:true})).toBeVisible();
    await expect(only.locator("blockquote")).toHaveCount(0);
    await page.clock.runFor(16000);
    assert.equal(writes.length,1);
    await only.getByRole("button",{name:"取消"}).click();
    await expect(field).toHaveValue("未保存的修改需要保留");
    await menu("仅删除笔记（保留划线）");
    request.fail=true;
    await only.getByRole("button",{name:"确认删除"}).click();
    await expect(dialog.getByRole("alert")).toContainText("保存结果未确认");
    await expect(field).toHaveValue("未保存的修改需要保留");
    assert.equal(marks[0].note,savedNote);

    request.fail=false;
    await button("重新载入").click();
    page.once("dialog",d=>d.accept());
    await button("采用已保存的笔记").click();
    await field.fill("");
    await button("仅删除笔记（保留划线）").click();
    await expect(only.getByText(savedNote.trim(),{exact:true})).toBeVisible();
    await only.getByRole("button",{name:"确认删除"}).click();
    await expect.poll(()=>marks[0]?.note).toBe("");
    assert.equal(marks.length,1);
    await expect(dialog.locator(".note-window-status")).toHaveText("已同步");
    await menu("删除划线");
    const highlight=page.getByRole("dialog",{name:"删除划线",exact:true});
    await expect(highlight.locator("blockquote")).toHaveText(quote);
    await expect(highlight.getByRole("heading",{name:"笔记内容"})).toHaveCount(0);
    await highlight.getByRole("button",{name:"确认删除"}).click();
    await expect.poll(()=>marks.length).toBe(0);
  }finally{await fixture.stop();}
});

test("passage save feedback distinguishes leaving, manual saves and color-only changes",async()=>{
  const fixture=await passageNoteFixture();
  try{
    const {page,dialog,field,select,button}=await fixture.open();
    await page.clock.install();await select();
    await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+2000)));
    const feedback=page.getByRole("status",{name:"操作提示"});
    const reopen=async()=>{await page.getByRole("button",{name:/查看选区笔记/}).click();await expect(field).toBeVisible();};
    await field.fill("先自动保存");await page.clock.runFor(1000);
    await expect(dialog.getByText("已同步",{exact:true})).toBeVisible();
    await expect(feedback).toBeEmpty();
    await button("返回划线列表").click();
    await expect(feedback).toHaveText("已为您自动保存");
    await page.clock.runFor(2600);await reopen();
    await button("粉色下划线").click();
    await expect.poll(()=>fixture.marks[0]?.color).toBe("pink");
    await button("关闭").click();await expect(dialog).toHaveCount(0);await expect(feedback).toBeEmpty();
    await reopen();
    await field.fill("手动保存");await field.press("Meta+s");
    await expect(feedback).toHaveText("已保存");
    const saveIcon=button("立即保存").locator("svg");
    const check=await toastIcon(page,"已保存").innerHTML();
    await expect.poll(()=>saveIcon.innerHTML()).toBe(check);
    await page.clock.runFor(1600);await expect.poll(()=>saveIcon.innerHTML()).not.toBe(check);
    await button("关闭").click();await expect(dialog).toHaveCount(0);
    await expect(feedback).toHaveText("已保存");
    await page.clock.runFor(2600);await reopen();
    await field.fill("切换编辑器");await dialog.getByRole("tab",{name:"文章笔记"}).click();
    await expect(feedback).toHaveText("已为您自动保存");
    await page.clock.runFor(2600);
    await page.getByRole("tab",{name:/划线与笔记/}).click();
    await button("返回划线列表").click();await expect(dialog).toHaveCount(0);
    await expect(feedback).toBeEmpty();
  }finally{await fixture.stop();}
});

test("passage notes wait for IME, serialize the first POST and subsequent PATCH, and never autosave an empty field",async()=>{
  const fixture=await passageNoteFixture(),delayed=Promise.withResolvers<void>();
  const {open,request,writes,marks}=fixture;
  try{
    const {page,dialog,button,field,select}=await open();
    await page.clock.install();
    await select();
    await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+2000)));
    const status=dialog.locator(".note-window-status");
    const feedback=page.getByRole("status",{name:"操作提示"});
    await field.dispatchEvent("compositionstart");await field.fill("拼音");
    await page.clock.runFor(15001);
    assert.equal(writes.length,0);
    request.wait=delayed.promise;
    await field.dispatchEvent("compositionend");await field.fill("第一段");
    await page.clock.runFor(5);
    await expect.poll(()=>writes.length).toBe(1);
    await field.fill("补充");await field.press("Control+s");await field.press("Meta+s");
    await expect(status).toHaveText("保存中…");
    assert.equal(writes.length,1);
    delayed.resolve();
    await expect.poll(()=>marks[0]?.note).toBe("补充");
    await expect(status).toHaveText("已同步");
    await expect(feedback).toBeEmpty();
    await page.clock.runFor(2600);
    await expect(field).toBeFocused();
    assert.deepEqual(writes,[
      {method:"POST",path:"/annotations",note:"第一段",expectedVersion:undefined},
      {method:"PATCH",path:"/annotations/mark-1",note:"补充",expectedVersion:1},
    ]);
    await field.fill("再次输入");await page.clock.runFor(999);
    assert.equal(writes.length,2);
    await page.clock.runFor(1);await expect.poll(()=>marks[0]?.note).toBe("再次输入");
    await expect(status).toHaveText("已同步");
    await expect(feedback).toBeEmpty();
    for(let n=0;n<20;n++){await field.fill("连续输入"+n);await page.clock.runFor(750);}
    await expect.poll(()=>marks[0]?.note).toBe("连续输入19");
    await expect(status).toHaveText("已同步");
    await field.fill("  ");await field.press("Control+s");await page.clock.runFor(16000);
    await expect(button("仅删除笔记（保留划线）")).toBeVisible();
    await button("最小化").click();await expect(feedback).toBeEmpty();
    await button("还原").click();await field.fill("连续输入19");
    await button("最小化").click();await expect(feedback).toBeEmpty();
    await button("还原").click();await field.fill("  ");
    await button("关闭").click();await expect(dialog).toHaveCount(0);
    await expect(feedback).toBeEmpty();
    assert.equal(writes.length,4);assert.equal(marks[0].note,"连续输入19");
    await page.getByRole("button",{name:/查看选区笔记/}).click();
    await field.fill("关闭前保存");await button("关闭").click();
    await expect(dialog).toHaveCount(0);
    await expect(feedback).toHaveText("已为您自动保存");
    assert.equal(marks[0].note,"关闭前保存");
    assert.equal(marks[0].version,5);
  }finally{delayed.resolve();await fixture.stop();}
});

test("a delayed reload after an unconfirmed deletion keeps edits typed during the check",async()=>{
  const fixture=await passageNoteFixture(),read=Promise.withResolvers<void>();
  const {open,request,writes,marks}=fixture;
  try{
    const {page,dialog,button,field,select}=await open();
    await select();
    await field.fill("原笔记");await button("立即保存").click();
    await expect(dialog.getByText("已同步",{exact:true})).toBeVisible();
    request.fail=true;
    await button("更多操作").click();
    await page.getByRole("menuitem",{name:"删除划线和笔记"}).click();
    const remove=page.getByRole("dialog",{name:"删除划线和笔记"});
    await remove.getByRole("button",{name:"确认删除"}).click();
    await expect(remove.getByRole("alert")).toBeVisible();
    request.fail=false;
    request.read=read.promise;
    await remove.getByRole("button",{name:"重新载入"}).click();
    await field.fill("核对时继续写的内容");
    await page.evaluate(()=>window.dispatchEvent(new Event("pagehide")));
    read.resolve();
    await expect(button("用当前草稿覆盖")).toBeVisible();
    await expect(field).toHaveValue("核对时继续写的内容");
    assert.deepEqual(writes.map(entry=>entry.method),["POST","DELETE"]);
    assert.equal(marks[0].note,"原笔记");
    await button("用当前草稿覆盖").click();
    await expect.poll(()=>marks[0].note).toBe("核对时继续写的内容");
    await expect(dialog.locator(".note-window-status")).toHaveText("已同步");
  }finally{read.resolve();await fixture.stop();}
});

test("passage note uncertainty and the saved count fit a dark desktop window before and after resizing",async()=>{
  const fixture=await passageNoteFixture();
  try{
    for(let i=0;i<99;i++)fixture.marks.push({id:"old-"+i,bodyKey:"b".repeat(64),version:1,
      start:i*4,end:i*4+3,quote:"旧摘录",color:"yellow",note:""});
    const {page,dialog,button,field,select}=await fixture.open();
    await page.emulateMedia({colorScheme:"dark"});
    await page.setViewportSize({width:1440,height:900});
    await select();await field.fill("已保存的摘录");await field.press("Control+s");
    await expect(dialog.getByText("已同步",{exact:true})).toBeVisible();
    fixture.request.fail=true;
    await field.fill("保留这份草稿");await field.press("Control+s");
    const status=dialog.getByText("保存结果未确认",{exact:true});
    await expect(status).toBeVisible();
    const count=dialog.getByRole("tab",{name:/划线与笔记 100/});
    const check=async()=>{
      for(const locator of [status,count,button("立即保存"),button("关闭")]){
        await expect(locator).toBeInViewport({ratio:1});
        assert(await locator.evaluate(node=>node.clientWidth>=node.scrollWidth&&node.clientHeight>=node.scrollHeight));
      }
    };
    await check();
    await page.setViewportSize({width:1100,height:700});
    await check();
    const corner=(await dialog.locator('[data-resize="se"]').boundingBox())!;
    await page.mouse.move(corner.x+5,corner.y+5);await page.mouse.down();
    await page.mouse.move(corner.x-130,corner.y+5);await page.mouse.up();
    await expect.poll(async()=>(await dialog.boundingBox())!.width).toBeLessThanOrEqual(365);
    await check();await expect(dialog.getByRole("alert")).toContainText("草稿已保留");
  }finally{await fixture.stop();}
});

test("a new passage draft is encrypted, scoped to its exact passage and session, and recoverable from the list without a mark",async()=>{
  const fixture=await passageNoteFixture();
  const {open,request,writes,marks,session}=fixture;
  try{
    const {page,trigger,dialog,select,field,button}=await open();
    request.fail=true;
    await select(1);await field.fill("本机独立草稿");await button("关闭").click();
    await expect(dialog.getByRole("alert")).toContainText("保存结果未确认");
    await expect(button("立即保存").locator("..")).toHaveAttribute("data-tip","保存结果未确认");
    await field.press("Control+s");
    await page.waitForTimeout(1100);
    assert.equal(writes.length,1);
    const stored=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
    for(const secret of ["本机独立草稿","同一段引文",session.csrf])assert(!stored.includes(secret));
    const original=request.html;
    request.html+="<p>另一个版本</p>";
    const other=await open();
    await other.select(1);await expect(other.button("恢复草稿")).toHaveCount(0);
    await other.page.close();
    request.html=original;
    const secret=session.csrf;session.csrf="another-login";
    const next=await open();
    await next.select(1);await expect(next.button("恢复草稿")).toHaveCount(0);
    await next.page.close();session.csrf=secret;
    page.once("dialog",d=>d.accept());await page.reload();
    await expect(trigger).toHaveAccessibleName(/有草稿/);
    await select(0);await expect(button("恢复草稿")).toHaveCount(0);await button("关闭").click();
    await trigger.click();
    await page.getByRole("tab",{name:/划线与笔记/}).click();
    await page.getByRole("button",{name:"查看草稿"}).click();
    await expect(dialog.getByText("本机独立草稿",{exact:true})).toBeVisible();
    await expect(field).toHaveValue("");
    assert.equal(marks.length,0);assert.equal(writes.length,1);
    request.fail=false;request.wrongQuote=true;
    await button("恢复草稿").click();await expect(field).toHaveValue("本机独立草稿");
    await field.press("Meta+s");
    await expect(dialog.getByRole("alert")).toContainText("保存结果未确认");
    assert(marks[0].start>0);
    await button("重新载入").click();await expect.poll(()=>marks[0]?.note).toBe("本机独立草稿");
    await button("返回划线列表").click();
    await expect(page.getByRole("dialog",{name:"本文划线与笔记"})).toBeVisible();
    await expect(page.getByRole("button",{name:"查看草稿"})).toHaveCount(0);
    assert.equal(writes.length,2);
    await page.getByRole("dialog",{name:"本文划线与笔记"}).getByRole("button",{name:"关闭",exact:true}).click();await page.reload();
    await expect(trigger).toHaveAccessibleName("笔记（1 处划线）");
    await page.getByRole("button",{name:"编辑笔记",exact:true}).click();
    await expect(page.getByRole("dialog",{name:"文章笔记"}).getByRole("textbox",{name:"文章笔记"})).toHaveValue("独立整篇笔记");
  }finally{await fixture.stop();}
});

test("recreating a mark at the same version requires explicit review, and expired passage saves cannot queue more writes",async()=>{
  const fixture=await passageNoteFixture(),delayed=Promise.withResolvers<void>();
  const {open,request,writes,marks,session}=fixture;
  try{
    const {page,dialog,select,field,button}=await open();
    await select();await field.fill("初次保存");await field.press("Control+s");
    await expect.poll(()=>marks[0]?.note).toBe("初次保存");
    request.fail=true;await field.fill("旧划线草稿");await field.press("Meta+s");
    await expect(dialog.getByRole("alert")).toBeVisible();
    marks[0]={...marks[0],id:"replacement",note:"另一窗口重建",color:"blue"};
    request.fail=false;
    page.once("dialog",d=>d.accept());await page.reload();
    await page.getByRole("button",{name:/查看选区笔记/}).click();
    await button("恢复草稿").click();
    await expect(field).toHaveValue("旧划线草稿");
    await expect(dialog.getByText("另一窗口重建",{exact:true})).toBeVisible();
    await field.press("Control+s");await page.waitForTimeout(1100);
    assert.equal(writes.length,2);
    await button("用当前草稿覆盖").click();await expect(dialog.getByText("已同步",{exact:true})).toBeVisible();
    assert.equal(marks[0].note,"旧划线草稿");assert.equal(marks[0].color,"blue");
    assert.equal(writes[2].path,"/annotations/replacement");
    request.wait=delayed.promise;
    await field.fill("迟到的保存");await field.press("Control+s");
    await expect.poll(()=>writes.length).toBe(4);
    await field.fill("不能补交");await field.press("Control+s");
    session.active=false;await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await expect(dialog).toHaveCount(0);
    delayed.resolve();await page.waitForTimeout(1200);
    assert.equal(writes.length,4);
    assert(!(await page.content()).includes("不能补交"));
  }finally{delayed.resolve();await fixture.stop();}
});

test("a second passage editor cannot recover a stale draft or overwrite a newer edit from another window",async()=>{
  const fixture=await passageNoteFixture();
  const {open,request,writes,marks}=fixture;
  try{
    const first=await open();
    request.fail=true;
    await first.select();await first.field.fill("未同步内容");await first.field.press("Control+s");
    await expect(first.dialog.getByRole("alert")).toBeVisible();
    const second=await open();
    await second.select();await expect(second.button("恢复草稿")).toBeVisible();
    await first.field.fill("继续修改");
    const check=first.page.waitForResponse(response=>response.url().endsWith("/api/admin/me"));
    await first.field.evaluate((el:HTMLTextAreaElement)=>{
      el.setSelectionRange(1,2);window.dispatchEvent(new Event("focus"));
    });
    await check;
    await expect(first.field).toHaveValue("继续修改");
    await expect(first.field).toBeFocused();
    await expect.poll(()=>first.field.evaluate((el:HTMLTextAreaElement)=>[el.selectionStart,el.selectionEnd])).toEqual([1,2]);
    await second.button("恢复草稿").click();
    await expect(second.field).toHaveValue("");
    await expect(second.button("恢复草稿")).toHaveCount(0);
    request.fail=false;
    await second.field.fill("新窗口已保存");await second.field.press("Control+Enter");
    await expect(second.dialog).toHaveCount(0);
    await first.button("重新载入").click();
    await expect(first.field).toHaveValue("继续修改");
    await expect(first.dialog.getByText("新窗口已保存",{exact:true})).toBeVisible();
    await first.field.press("Meta+s");await first.page.waitForTimeout(1100);
    assert.equal(writes.length,2);assert.equal(marks[0].note,"新窗口已保存");
    first.page.once("dialog",d=>d.accept());await first.button("采用已保存的笔记").click();
    await expect(first.field).toHaveValue("新窗口已保存");
  }finally{await fixture.stop();}
});

test("library restores consecutive pages, deep article focus, filter focus and quick favorite failures",async()=>{
  let fail=false,held=false,release=()=>{},starred=false,slowFilter=false,version=2;
  const filterStarted=Promise.withResolvers<void>(),finishFilter=Promise.withResolvers<void>();
  const restoreStar=Promise.withResolvers<void>();
  let restoring=false;
  const pending=new Promise<void>(resolve=>release=resolve);
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==="/api/admin/me")return {name:"Owner",csrf:"fixture"};
    if(url.pathname==="/api/admin/reader/views"||url.pathname==="/api/site/categories")return {items:[]};
    if(url.pathname==="/api/site/topics")return {topics:[]};
    const item=(index:number)=>({id:"page-book-"+index,title:"List item "+index,source:"Reading",topicSlugs:[],classificationVersion:0,
      state:{articleId:"page-book-"+index,status:"reading",starred:index===27?starred:true,version},annotationCount:0,matches:[]});
    if(url.pathname==="/api/admin/reader/library"){
      if(slowFilter){filterStarted.resolve();await finishFilter.promise;}
      const cursor=Number(url.searchParams.get("cursor")??1);
      const count=Number(url.searchParams.get("limit")??40);
      const items=Array.from({length:count},(_,i)=>item(i+1)).filter(row=>!url.searchParams.has("starred")||row.state.starred);
      return {items,total:200,nextCursor:cursor<5?String(cursor+1):null,filters:{sources:[{id:"demo",name:"Reading"}],topics:[],categories:[]}};
    }
    if(url.pathname==="/api/admin/reader/articles/page-book-27")return {article:item(27),state:item(27).state,note:{text:"",version:0},currentSnapshot:null};
    if(url.pathname==="/api/admin/reader/articles/page-book-27/state"){
      let raw="";for await(const chunk of req)raw+=chunk;
      const patch=JSON.parse(raw);
      assert.deepEqual(patch,{starred:!starred,expectedVersion:version});
      if(held)await pending;
      if(restoring)await restoreStar.promise;
      if(fail){res.statusCode=409;return {detail:"版本冲突"};}
      starred=patch.starred;version++;return item(27).state;
    }
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1278,height:631}});
    await page.context().addCookies([{name:"testowner",value:"1",url:web.origin}]);
    await visit(page,web.origin+"/admin/reader?limit=8");
    const link=(name:string)=>page.getByRole("link",{name,exact:true});
    for(let i=2;i<=5;i++){await link("更早的文章").click();await expect(page).toHaveURL(new RegExp("cursor="+i+"$"));}
    for(let i=4;i>=1;i--){
      await link("上一页").click();
      await expect.poll(()=>new URL(page.url()).searchParams.get("cursor")).toBe(i===1?null:String(i));
      assert.equal(new URL(page.url()).searchParams.get("limit"),"8");
    }
    await visit(page,web.origin+"/admin/reader?sourceId=demo&status=reading");
    await link("更早的文章").click();
    // 两页的测试文章同名，等第二页的分页控件出现后再定位文章。
    await expect(link("上一页")).toBeVisible();
    const article=link("List item 27");
    await article.evaluate(el=>el.scrollIntoView({block:"center"}));
    await article.focus();const top=await page.evaluate(()=>scrollY);
    assert.ok(top>1000);await article.press("Enter");
    await link("分类与主题").click();
    await page.getByRole("main").getByRole("link",{name:"私人书库",exact:true}).first().click();
    await expect(article).toBeFocused();await expect(article).toBeInViewport({ratio:1});
    assert.ok(Math.abs(top-await page.evaluate(()=>scrollY))<3);
    await expect(link("上一页")).toHaveAttribute("href",/sourceId=demo&status=reading$/);
    const star=page.getByRole("button",{name:/收藏 List item 27$/});
    await star.press("Enter");await expect(star).toHaveAttribute("aria-pressed","true");await expect(star).toBeFocused();
    await expect(page.getByRole("status",{name:"操作提示"})).toBeEmpty();
    fail=true;await star.press("Enter");await expect(page.getByRole("alert")).toBeInViewport();await expect(star).toBeFocused();
    await link("移除来源：Reading").press("Enter");await expect(link("移除阅读状态：在读")).toBeFocused();
    await link("移除阅读状态：在读").press("Enter");await expect(page.getByRole("searchbox",{name:"关键词"})).toBeFocused();
    await visit(page,web.origin+"/admin/reader?starred=true");
    fail=false;await star.press("Enter");
    await expect(page.getByRole("button",{name:"取消收藏 List item 28",exact:true})).toBeFocused();
    const undo=page.getByRole("button",{name:"撤销",exact:true});
    const removed=await toastIcon(page,"已取消收藏").innerHTML();
    restoring=true;await undo.click();
    await expect(toastIcon(page,"正在恢复收藏…")).toBeVisible();
    await expect(page.getByRole("status",{name:"操作提示"}).locator("button, a")).toHaveCount(0);
    restoreStar.resolve();restoring=false;
    await expect(star).toHaveAttribute("aria-pressed","true");
    assert.notEqual(await toastIcon(page,"已恢复收藏").innerHTML(),removed);
    await star.press("Enter");await expect(star).toHaveCount(0);
    await visit(page,web.origin+"/admin/reader");
    held=true;await star.press("Enter");await article.focus();release();
    await expect(star).toHaveAttribute("aria-pressed","true");await expect(article).toBeFocused();
    await visit(page,web.origin+"/admin/reader?sourceId=demo&status=reading");
    slowFilter=true;
    await link("移除来源：Reading").press("Enter");await filterStarted.promise;
    const keyword=page.getByRole("searchbox",{name:"关键词"});
    await keyword.fill("新的检索草稿");finishFilter.resolve();
    await expect(link("移除来源：Reading")).toHaveCount(0);
    await expect(keyword).toHaveValue("新的检索草稿");await expect(keyword).toBeFocused();
  }finally{restoreStar.resolve();finishFilter.resolve();release();await browser.close();await web.stop();}
});

test('an earlier annotation locates a unique quote without replacing it or guessing among duplicates',async()=>{
  const id='earlier-quote',mark={id:'earlier',bodyKey:'9'.repeat(64),quote:'版本保留',start:0,end:4,color:'yellow',note:'旧笔记',version:1};
  const writes:string[]=[];
  let html='<p>新内容。</p>'.repeat(36)+'<p>这里说明<strong>版本保留</strong>的办法。</p>';
  const web=await startWebServer(fakeApi((url,_res,req)=>{
    if(url.pathname==='/api/site/items/'+id)return itemDetail({id,title:'换版',bodyHtml:html});
    if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'fixture'};
    if(url.pathname.startsWith('/api/admin/reader/articles/')){
      if(req.method!=='GET')writes.push(url.pathname);
      if(url.pathname.endsWith('/annotations'))return {items:[mark]};
      return {state:{starred:false,status:'to-read',version:0},note:{text:'',version:0}};
    }
  })),browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1280,height:720}});
    await page.context().addCookies([{name:'testowner',value:'1',url:web.origin}]);
    const find=async()=>{
      await visit(page,web.origin+'/items/'+id);await page.getByRole('button',{name:'笔记（1 处划线）'}).click();
      await page.getByRole('button',{name:'在新版中查找'}).click();
    };
    await find();await expect(page.getByRole('region',{name:'文章正文'}).getByText('版本保留',{exact:true})).toBeInViewport();
    await expect(page.getByRole('dialog',{name:'本文划线与笔记'})).toBeVisible();
    await expect(page.getByRole('dialog',{name:'本文划线与笔记'}).getByText('原文已更新',{exact:true})).toBeVisible();
    html+='<p>版本保留</p>';await find();await expect(page.getByRole('dialog')).toContainText('未找到唯一');
    assert.deepEqual(writes,[]);
  }finally{await browser.close();await web.stop();}
});

test('initial owner loading merges focus rechecks and never replaces a newly edited draft',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,reads=0,releaseFirst=()=>{},releaseSecond=()=>{},begun=()=>{};
  const first=new Promise<void>(resolve=>releaseFirst=resolve),second=new Promise<void>(resolve=>releaseSecond=resolve),started=new Promise<void>(resolve=>begun=resolve);
  const value={state:{articleId:'initial-owner',starred:false,status:'to-read',version:0,updatedAt:null},note:{articleId:'initial-owner',text:'Saved note',version:1,updatedAt:null}};
  try{
    web=await startWebServer(fakeApi(async(url)=>{
      if(url.pathname==='/api/site/items/initial-owner')return itemDetail({id:'initial-owner',title:'Concurrent owner loading'});
      if(url.pathname==='/api/auth/session')return {authenticated:true};
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/articles/initial-owner'){reads++;if(reads===1){begun();await first;}else await second;return value;}
      if(url.pathname==='/api/site/engagement')return {items:[]};
    }));
    const page=await browser.newPage();await visit(page,web.origin+'/items/initial-owner');await started;
    const checked=page.waitForResponse(response=>response.url().endsWith('/api/auth/session'));await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await(await checked).finished();await page.waitForTimeout(100);
    releaseFirst();await page.getByRole('button',{name:'编辑笔记',exact:true}).click();await page.getByRole('textbox',{name:'文章笔记',exact:true}).fill('Keep this newly edited draft');
    const late=reads>1?page.waitForResponse(response=>response.url().endsWith('/articles/initial-owner')):null;releaseSecond();if(late)await(await late).finished();await page.waitForLoadState('networkidle');
    await expect(page.getByRole('textbox',{name:'文章笔记',exact:true})).toHaveValue('Keep this newly edited draft');assert.equal(reads,1);
  }finally{releaseFirst();releaseSecond();await browser.close();await web?.stop();}
});

test('late private saves cannot restore owner state after the quiet session probe expires',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,expired=false,release=()=>{},begun=()=>{};
  const pending=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>begun=resolve);
  const state={articleId:'late-state',starred:false,status:'to-read',version:0,updatedAt:null},note={articleId:'late-state',text:'Private sentinel note',version:1,updatedAt:null};
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/items/late-state')return itemDetail({id:'late-state',title:'Late private response'});
      if(url.pathname==='/api/auth/session')return {authenticated:!expired};
      if(url.pathname==='/api/admin/me'){if(expired){res.statusCode=401;return {};}return {name:'Owner',csrf:'test-csrf'};}
      if(url.pathname==='/api/admin/reader/articles/late-state/state'&&req.method==='PATCH'){begun();await pending;return {...state,starred:true,version:1};}
      if(url.pathname==='/api/admin/reader/articles/late-state')return {state,note};
      if(url.pathname==='/api/site/engagement')return {items:[]};
    }));
    const context=await browser.newContext();await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/items/late-state');await expect(page.getByText(note.text,{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'收藏文章',exact:true}).click();await started;expired=true;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.getByText(note.text,{exact:true})).toHaveCount(0);
    const returned=page.waitForResponse(response=>response.url().endsWith('/late-state/state'));release();await(await returned).finished();await page.waitForLoadState('networkidle');
    await expect(page.getByText(note.text,{exact:true})).toHaveCount(0);assert(!(await page.content()).includes(note.text));
  }finally{release();await browser.close();await web?.stop();}
});

test('private reading skips the history list but keeps downloads, previous reading position and exact citation links',async()=>{
  const browser=await chromium.launch();
  let historyRequests=0,zipAttempts=0,retries=0;
  const time='2026-10-28T18:30:00.000Z',snapshot={id:'current',articleId:'book',title:'Book',sourceName:'Source',createdAt:time,bodyRevision:2,status:'complete',quality:'ready',issues:[],resources:[],bodyHtml:'<p>正文</p>',outline:[],originalUrl:'https://example.org'};
  const web=await startWebServer(fakeApi((url,res)=>{
    if(url.pathname.endsWith('/export.zip')){
      if(!zipAttempts++){res.statusCode=503;return {detail:'failed'};}
      res.setHeader('Content-Type','application/zip');res.setHeader('Content-Disposition','attachment; filename="original.zip"');
      res.end('zip');return;
    }
    if(url.pathname.endsWith('/retry')){retries++;return {queued:false};}
    if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'fixture'};
    if(url.pathname==='/api/admin/reader/articles/book')return {article:{id:'book',title:'Book',classificationVersion:0,category:null,topicSlugs:[]},note:{text:'',version:0},state:{status:'read',version:1},currentSnapshot:snapshot};
    if(url.pathname==='/api/site/categories')return {items:[]};
    if(url.pathname==='/api/site/topics')return {topics:[]};
    if(url.pathname.endsWith('/snapshots')||url.pathname.endsWith('/compare')){historyRequests++;return {items:[]};}
    if(url.pathname.endsWith('/snapshots/old'))return {...snapshot,id:'old',bodyRevision:1,bodyHtml:'<p>之前读过的段落</p><p>被引用的段落</p>',
      status:'partial',resources:[{original_url:'https://example.org/missing.png',status:'failed',error:'internal error'}]};
    if(url.pathname.endsWith('/position'))return {position:null,previous:url.pathname.includes('/current/')?{snapshotId:'old',bodyRevision:1}:null};
  }));
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const query='?q=book&status=read&cursor=next';
    await page.context().addCookies([{name:'testowner',value:'1',url:web.origin}]);
    const articleUrl=web.origin+'/admin/reader/articles/book?'+new URLSearchParams({library:query});
    await visit(page,articleUrl);
    const previous=page.getByRole('link',{name:'打开上次阅读的原文'});
    await expect(previous).toBeVisible();await page.getByRole('heading',{name:'Book',exact:true}).click();
    await expect(page.getByRole('main')).not.toContainText(/归档版本|历史版本|对比版本|正文修订|已完整保存/);
    const download=page.getByRole('link',{name:'下载离线 ZIP'});
    await expect(download).toHaveAttribute('href','/api/admin/reader/snapshots/current/export.zip');
    await download.click();await expect(page.getByRole('alert')).toContainText('下载失败');await expect(page).toHaveURL(articleUrl);
    const file=page.waitForEvent('download');await page.getByRole('button',{name:'重试下载'}).click();
    assert.equal((await file).suggestedFilename(),'original.zip');assert.equal(zipAttempts,2);
    await previous.press('Enter');await expect(page).toHaveURL(/snapshots\/old\?/);
    await expect(download).toHaveAttribute('href','/api/admin/reader/snapshots/old/export.zip');
    await expect(page.getByText(/有 1 张图片暂不可用/)).toBeVisible();
    await page.getByRole('button',{name:'重试缺失图片'}).click();
    await expect(page.getByText(/图片已归档完成/)).toBeVisible();assert.equal(retries,1);
    await expect(page.getByRole('main')).not.toContainText(/internal error|missing\.png/);
    await page.getByRole('link',{name:'查看当前文章'}).click();
    // The snapshot has its own return link. Check both links on the destination after navigation.
    await expect(page).toHaveURL(articleUrl);
    const returns=page.getByRole('main').getByRole('link',{name:'私人书库',exact:true});
    await expect(returns).toHaveCount(2);
    for(const link of await returns.all())await expect(link).toHaveAttribute('href','/admin/reader'+query);
    await visit(page,web.origin+'/admin/reader/snapshots/old#research-block-1');
    await expect(page.getByText('被引用的段落',{exact:true})).toBeFocused();
    await expect(page.getByRole('link',{name:'查看当前文章'})).toHaveAttribute('href','/admin/reader/articles/book');
    assert.equal(historyRequests,0);
  }finally{await browser.close();await web.stop();}
});

for(const engine of [chromium,webkit])test(`private reading navigation resumes saved sections across visits and layout changes (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,position:ReaderPosition|null={snapshotId:'resume-snapshot',bodyRevision:2,anchor:'sec-1',offset:0.25,progress:0.15,version:1,updatedAt:'2026-10-28T00:00:00Z'},puts=0,otherWrites=0;
  const outline=[1,2,3,4].map(n=>({id:'sec-'+n,text:n===2?'Chapter 2: a long section title that remains readable in a narrow viewport':'Chapter '+n,level:n===3?3:2}));
  const html=outline.map(({id,text,level})=>`<h${level} id="${id}">${text}</h${level}>`+Array.from({length:9},(_,n)=>`<p>${text} paragraph ${n}. ${'Long reading content. '.repeat(12)}</p>`).join('')).join('');
  const snapshot={id:'resume-snapshot',articleId:'resume-ui',title:'Continue reading',sourceName:'Source',author:null,publishedAt:null,discoveredAt:'2026-10-28T00:00:00Z',bodyRevision:2,createdAt:'2026-10-28T00:00:00Z',status:'complete',quality:'ready',issues:[],resources:[],bodyHtml:html,outline,originalUrl:'https://example.com/resume'};
  const note={articleId:'resume-ui',text:'Keep saved note',version:1,updatedAt:null},state={articleId:'resume-ui',starred:true,status:'read',version:5,updatedAt:null};
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/categories')return {items:[{id:'uncategorized',name:'待分类'}]};if(url.pathname==='/api/site/topics')return {topics:[]};
      if(url.pathname.startsWith('/api/admin/')){
        if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
        if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
        if(url.pathname.endsWith('/position')){
          if(req.method==='PUT'){assert.equal(req.headers['x-csrf-token'],'test-csrf');let body='';for await(const part of req)body+=part;const patch=JSON.parse(body);if(patch.expectedVersion!==(position?.version??0)){res.statusCode=409;return {detail:'另一窗口已更新'};}puts++;position={snapshotId:snapshot.id,bodyRevision:2,anchor:patch.anchor,offset:patch.offset,progress:patch.progress,version:(position?.version??0)+1,updatedAt:new Date().toISOString()};return position;}
          return {position,previous:null};
        }
        if(url.pathname.endsWith('/note')&&req.method==='PUT'){res.statusCode=503;return {};}
        if(req.method!=='GET')otherWrites++;
        if(url.pathname==='/api/admin/reader/snapshots/resume-snapshot')return snapshot;
        if(url.pathname==='/api/admin/reader/articles/resume-ui')return {article:{id:'resume-ui',title:snapshot.title,classificationVersion:0,category:null,topicSlugs:[]},note,state,currentSnapshot:snapshot};
      }
    }));
    const context=await browser.newContext({viewport:{width:engine===webkit?390:1440,height:850},reducedMotion:'reduce'});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const first=await context.newPage();await visit(first,web.origin+'/admin/reader/articles/resume-ui');await expect(first.getByText('Keep saved note',{exact:true})).toBeVisible();await expect(first.getByRole('button',{name:/继续阅读/})).toBeVisible();
    if(engine===webkit)await first.getByLabel('展开文章目录',{exact:true}).click();
    const nav=first.locator('nav[aria-label="'+(engine===webkit?'折叠文章目录':'文章目录')+'"]');await nav.getByRole('link',{name:outline[1]!.text,exact:true}).click();await expect(nav.getByRole('link',{name:outline[1]!.text,exact:true,includeHidden:true})).toHaveAttribute('aria-current','location');
    await expect.poll(()=>position?.anchor).toBe('sec-2');assert(position!.offset<0.005,'closing the resume offer must not move the selected section past its start');await expect(nav.getByRole('link',{name:outline[1]!.text,exact:true,includeHidden:true})).toHaveAttribute('aria-current','location');assert.equal(otherWrites,0);const saved={...position!},atVersion=puts;
    const second=await context.newPage();await visit(second,web.origin+'/admin/reader/articles/resume-ui');await expect(second.getByRole('button',{name:/继续阅读/})).toBeVisible();assert.equal(await second.evaluate(()=>window.scrollY),0);await second.waitForTimeout(1100);assert.equal(puts,atVersion,'opening a page never replaces the saved position');
    await second.getByRole('button',{name:/继续阅读/}).click();
    const distance=()=>second.locator('#sec-2').evaluate(el=>el.getBoundingClientRect().top-parseFloat(getComputedStyle(el).scrollMarginTop));await expect.poll(distance).toBeLessThan(4);assert.equal(puts,atVersion,'restoring is read-only');
    await second.evaluate(()=>{const p=document.querySelector('#sec-1 + p') as HTMLElement;p.style.paddingTop='700px';});await expect.poll(distance).toBeLessThan(4);await expect.poll(distance).toBeGreaterThan(-4);
    await second.setViewportSize({width:390,height:740});await expect.poll(distance).toBeLessThan(4);await expect.poll(distance).toBeGreaterThan(-4);assert.equal(puts,atVersion);assert.equal(position!.version,saved.version);assert.equal(otherWrites,0);await expect(second.getByText('Keep saved note',{exact:true})).toBeVisible();
    await second.mouse.move(180,500);await second.mouse.wheel(0,360);await expect.poll(()=>puts).toBe(atVersion+1);const beforeDisplay={...position!},displayVersion=puts;
    await first.getByRole('button',{name:'编辑笔记',exact:true}).click();await first.getByRole('textbox',{name:'文章笔记',exact:true}).fill('Display changes keep this unsaved draft');await first.getByRole('button',{name:'关闭',exact:true}).click();await first.getByText('阅读设置',{exact:true}).click();await first.getByRole('slider',{name:'正文字号',exact:true}).fill('20');await first.getByRole('group',{name:'正文行距',exact:true}).getByRole('radio',{name:'宽松',exact:true}).check();
    await expect.poll(()=>second.locator('#reader-body .prose').evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBe(20);
    const offset=()=>second.evaluate(anchor=>{const root=document.getElementById('reader-body')!,heading=document.getElementById(anchor!)!,next=heading.parentElement!.querySelector('#sec-3')!;const line=scrollY+parseFloat(getComputedStyle(root).scrollMarginTop),start=heading.getBoundingClientRect().top+scrollY,end=next.getBoundingClientRect().top+scrollY;return (line-start)/(end-start);},beforeDisplay.anchor);
    assert.equal(beforeDisplay.anchor,'sec-2');await expect.poll(offset).toBeGreaterThan(beforeDisplay.offset-0.005);await expect.poll(offset).toBeLessThan(beforeDisplay.offset+0.005);await second.waitForTimeout(1100);assert.equal(puts,displayVersion,'appearance-only reflow never writes reading position');assert.equal(position!.version,beforeDisplay.version);await first.getByRole('button',{name:'打开文章笔记（保存结果未确认）',exact:true}).click();await expect(first.getByRole('textbox',{name:'文章笔记',exact:true})).toHaveValue('Display changes keep this unsaved draft');
    const history=await context.newPage();await visit(history,web.origin+'/admin/reader/snapshots/resume-snapshot');await expect.poll(()=>history.locator('#reader-body .prose').evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBe(20);assert.equal(puts,displayVersion);
    await history.getByText('阅读设置',{exact:true}).click();await history.getByRole('group',{name:'正文宽度',exact:true}).getByRole('radio',{name:'窄',exact:true}).check();
    for(const path of ['/admin/reader/articles/resume-ui','/admin/reader/snapshots/resume-snapshot'])for(const width of [800,900,1440]){await history.setViewportSize({width,height:850});await visit(history,web.origin+path);const measure=await history.locator('#reader-body .prose').evaluate(el=>el.getBoundingClientRect().width);assert(measure<=641,`${path} at ${width}: narrow body ${measure} exceeds its reading measure`);assert(await history.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
    await history.getByText('阅读设置',{exact:true}).click();await history.getByRole('group',{name:'正文宽度',exact:true}).getByRole('radio',{name:'宽',exact:true}).check();await expect.poll(()=>history.locator('#reader-body .prose').evaluate(el=>el.getBoundingClientRect().width)).toBeGreaterThan(700);assert.equal(puts,displayVersion);
    await context.clearCookies();await second.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(second).toHaveURL(/\/admin\/login/);await expect(second.getByRole('heading',{name:outline[1]!.text,exact:true})).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

test('reading without headings stops after conflicts or failures, flushes on hide and expires with the session',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,attempts=0,mode=409,expired=false;
  let position:ReaderPosition|null=null;
  const snapshot={id:'plain-snapshot',articleId:'plain-ui',title:'Plain reading',sourceName:'Source',author:null,publishedAt:null,discoveredAt:'2026-10-28T00:00:00Z',bodyRevision:1,createdAt:'2026-10-28T00:00:00Z',status:'complete',quality:'ready',issues:[],resources:[],bodyHtml:Array.from({length:70},(_,n)=>`<p>Paragraph ${n}. ${'Plain article content. '.repeat(20)}</p>`).join(''),outline:[],originalUrl:'https://example.com/plain'};
  const note={articleId:'plain-ui',text:'Saved personal note',version:1,updatedAt:null},state={articleId:'plain-ui',starred:false,status:'to-read',version:0,updatedAt:null};
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/categories')return {items:[{id:'uncategorized',name:'待分类'}]};if(url.pathname==='/api/site/topics')return {topics:[]};
      if(url.pathname.startsWith('/api/admin/')){
        if(expired||!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
        if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
        if(url.pathname.endsWith('/position')){
          if(req.method==='GET')return {position,previous:null};
          attempts++;let body='';for await(const chunk of req)body+=chunk;const patch=JSON.parse(body);assert.equal(req.headers['x-csrf-token'],'test-csrf');
          if(mode===409){position={snapshotId:snapshot.id,bodyRevision:1,anchor:null,offset:0.4,progress:0.4,version:1,updatedAt:new Date().toISOString()};res.statusCode=409;return {detail:'Changed elsewhere'};}
          if(mode){if(mode===401)expired=true;res.statusCode=mode;return {};}
          assert.equal(patch.expectedVersion,position?.version??0);return position={snapshotId:snapshot.id,bodyRevision:1,anchor:patch.anchor,offset:patch.offset,progress:patch.progress,version:(position?.version??0)+1,updatedAt:new Date().toISOString()};
        }
        if(url.pathname==='/api/admin/reader/articles/plain-ui')return {article:{id:'plain-ui',title:snapshot.title,classificationVersion:0,category:null,topicSlugs:[]},note,state,currentSnapshot:snapshot};
      }
    }));
    const context=await browser.newContext({reducedMotion:'reduce'});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader/articles/plain-ui');await expect(page.getByText('正在载入阅读位置…',{exact:true})).toHaveCount(0);await page.mouse.wheel(0,1200);await expect(page.getByRole('alert')).toContainText('另一窗口已更新');await expect(page.getByRole('button',{name:'载入阅读位置',exact:true})).toBeInViewport();const conflicted=attempts;await page.mouse.wheel(0,400);await page.waitForTimeout(1100);assert.equal(attempts,conflicted);
    mode=0;await page.getByRole('button',{name:'载入阅读位置',exact:true}).click();await page.getByRole('button',{name:/继续阅读/}).click();await page.mouse.wheel(0,200);await expect.poll(()=>position?.version).toBe(2);assert.equal(position!.anchor,null);
    await page.mouse.wheel(0,300);await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));await expect.poll(()=>position?.version).toBe(3);
    mode=503;await page.mouse.wheel(0,400);await expect(page.getByRole('alert')).toContainText('已停止自动保存');const failed=attempts;await page.mouse.wheel(0,200);await page.waitForTimeout(1100);assert.equal(attempts,failed);
    mode=401;await page.getByRole('button',{name:'载入阅读位置',exact:true}).click();await expect(page.getByRole('button',{name:/继续阅读/})).toBeVisible();await page.mouse.wheel(0,500);await expect(page).toHaveURL(/\/admin\/login/);await expect(page.getByLabel('文章笔记')).toHaveCount(0);await expect(page.getByText('Saved personal note',{exact:true})).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});
test('Markdown download exports the saved server note, keeps drafts and reports failures without navigating',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,fail=0,writes=0;
  const note={articleId:'export-ui',text:'Old saved note',version:1,updatedAt:null},state={articleId:'export-ui',starred:true,status:'reading',version:1,updatedAt:null};
  try{
    web=await startWebServer(fakeApi((url,res,req)=>{
      if(url.pathname==='/api/site/items/export-ui')return {id:'export-ui',title:'Export article',summary:null,source:{id:'ui',name:'UI'},author:null,links:{original:'https://example.com'},publishedAt:null,discoveredAt:'2026-10-27T02:00:00Z',timelineAt:'2026-10-27T02:00:00Z',category:null,tags:[],engagement:{views:0,likes:0},bodyState:{status:'not-permitted',bodyRevision:null,refreshPending:false,issues:[]},body:null,intro:null,related:[],topics:[]};
      if(url.pathname.startsWith('/api/admin/')){
        if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
        if(req.method!=='GET')writes++;
        if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
        if(url.pathname.endsWith('/note.md')){if(fail){res.statusCode=fail;return {detail:'导出暂时失败'};}res.setHeader('Content-Type','text/markdown; charset=utf-8');res.setHeader('Content-Disposition','attachment; filename="reading-note-export-ui.md"');return res.end('# Server article\n\nLatest saved note\n');}
        if(url.pathname==='/api/admin/reader/articles/export-ui')return {note,state};
      }
    }));
    const context=await browser.newContext({acceptDownloads:true});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/items/export-ui');
    await page.getByRole('button',{name:'编辑笔记',exact:true}).click();
    const noteWin=page.getByRole('dialog',{name:'文章笔记',exact:true});
    await noteWin.getByLabel('文章笔记').fill('Unsaved private draft');
    await expect(noteWin.locator('.note-tip-wrap[data-tip="导出已保存笔记 Markdown（不含当前草稿）"]')).toBeVisible();
    const downloading=page.waitForEvent('download');await noteWin.getByRole('button',{name:'导出 Markdown',exact:true}).click();const download=await downloading;assert.equal(download.suggestedFilename(),'reading-note-export-ui.md');const stream=await download.createReadStream();assert(stream);let content='';for await(const part of stream)content+=part;assert(content.includes('Latest saved note'));assert(!content.includes('Unsaved private draft'));await expect(noteWin.getByLabel('文章笔记')).toHaveValue('Unsaved private draft');assert.equal(writes,0);
    fail=503;await noteWin.getByRole('button',{name:'导出 Markdown',exact:true}).click();await expect(noteWin.getByRole('alert')).toContainText('导出暂时失败');await expect(page).toHaveURL(/\/items\/export-ui$/);await expect(noteWin.getByLabel('文章笔记')).toHaveValue('Unsaved private draft');
    fail=200;await noteWin.getByRole("button",{name:"重试导出"}).click();
    await expect(noteWin.getByRole("alert")).toContainText("未能获取笔记文件");
    fail=401;await noteWin.getByRole("button",{name:"重试导出"}).click();await expect(page.getByLabel('文章笔记')).toHaveCount(0);assert(!(await page.content()).includes('Unsaved private draft'));assert.equal(writes,0);
  }finally{await browser.close();await web?.stop();}
});

test('a late successful note export is discarded after session verification clears private tools',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,expired=false,release:(()=>void)|undefined,authorized:(()=>void)|undefined,downloads=0;
  const pending=new Promise<void>(resolve=>release=resolve),begun=new Promise<void>(resolve=>authorized=resolve);
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/items/late-export')return {id:'late-export',title:'Late export',summary:null,source:{id:'ui',name:'UI'},author:null,links:{original:'https://example.com'},publishedAt:null,discoveredAt:'2026-10-27T02:00:00Z',timelineAt:'2026-10-27T02:00:00Z',category:null,tags:[],engagement:{views:0,likes:0},bodyState:{status:'not-permitted',bodyRevision:null,refreshPending:false,issues:[]},body:null,intro:null,related:[],topics:[]};
      if(url.pathname==='/api/auth/session')return {authenticated:!expired};
      if(url.pathname.startsWith('/api/admin/')){
        if(expired||!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
        if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
        if(url.pathname.endsWith('/note.md')){authorized!();await pending;res.setHeader('Content-Type','text/markdown');return res.end('# Private saved note\n');}
        return {note:{articleId:'late-export',text:'Saved private note',version:1,updatedAt:null},state:{articleId:'late-export',starred:false,status:'to-read',version:0,updatedAt:null}};
      }
    }));
    const context=await browser.newContext({acceptDownloads:true});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();page.on('download',()=>downloads++);await visit(page,web.origin+'/items/late-export');await expect(page.getByText('Saved private note',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'导出文章笔记 Markdown',exact:true}).click();await begun;
    expired=true;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.getByText('Saved private note',{exact:true})).toHaveCount(0);
    const returned=page.waitForResponse(response=>response.url().endsWith('/note.md'));release!();const response=await returned;assert.equal(response.status(),200);await response.finished();await page.waitForTimeout(500);assert.equal(downloads,0,'a response from the expired private session must never create a download');assert(!(await page.content()).includes('Saved private note'));
  }finally{release?.();await browser.close();await web?.stop();}
});
async function articleNoteFixture() {
  const id="auto-note",base="/api/admin/reader/articles/"+id;
  const state={articleId:id,starred:false,status:"to-read",version:0};
  const note={articleId:id,text:"",version:0,updatedAt:null as string|null};
  const writes:{text:string;expectedVersion:number}[]=[];
  const session={csrf:"fixture-session-private",active:true};
  const request={wait:Promise.resolve(),fail:false};
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==="/api/site/items/"+id)return itemDetail({id,title:"整篇笔记测试"});
    if(url.pathname==="/api/auth/session")return {authenticated:session.active};
    if(!url.pathname.startsWith("/api/admin/"))return;
    if(!session.active){res.statusCode=401;return {};}
    if(url.pathname==="/api/admin/me")return {name:"Owner",csrf:session.csrf};
    if(url.pathname===base)return {state,note};
    if(url.pathname===base+"/annotations")return {items:[],currentBodyKey:"v1"};
    if(url.pathname===base+"/state"&&req.method==="PATCH"){
      let body="";for await(const part of req)body+=part;
      const {expectedVersion,...change}=JSON.parse(body);
      assert.equal(expectedVersion,state.version);
      Object.assign(state,change);state.version++;
      return state;
    }
    if(url.pathname===base+"/note"&&req.method==="PUT"){
      assert.equal(req.headers["x-csrf-token"],session.csrf);
      let body="";for await(const part of req)body+=part;
      const patch=JSON.parse(body);
      writes.push(patch);
      await request.wait;
      if(request.fail){res.statusCode=503;return {};}
      if(patch.expectedVersion!==note.version){res.statusCode=409;return {};}
      note.text=patch.text;note.version++;note.updatedAt="2026-10-01T06:32:00Z";
      return note;
    }
  }));
  const browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  const win=page.getByRole("dialog",{name:"文章笔记"});
  const field=win.getByRole("textbox",{name:"文章笔记"});
  const button=(name:string)=>win.getByRole("button",{name,exact:true});
  const open=async()=>{
    await visit(page,web.origin+"/items/"+id);
    await page.getByRole("button",{name:"编辑笔记",exact:true}).click();
  };
  return {page,win,button,field,open,note,writes,request,session,async stop(){await browser.close();await web.stop();}};
}

test("desktop controls show their own success without displacing a note error or stealing focus",async()=>{
  const fixture=await articleNoteFixture();
  const {page,open,field,button,request,win}=fixture;
  try{
    await page.clock.install();
    await open();
    await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+2000)));
    const feedback=page.getByRole("status",{name:"操作提示"});
    request.fail=true;
    await field.fill("未提交的文字");await field.press("Control+s");
    await expect(feedback).toHaveText("笔记保存结果未确认，草稿已保留");
    const star=page.getByRole("button",{name:"收藏文章",exact:true});
    const status=page.getByRole("combobox",{name:"阅读状态"});
    const controls=page.locator('#private-tools');
    const positions=()=>controls.evaluate(section=>[section.querySelector('button[aria-pressed]')!,section.querySelector('select')!,section.querySelector('h3')!].map(el=>{
      const {x,y,width,height}=el.getBoundingClientRect();return {x,y:y+scrollY,width,height};
    }));
    const before=await positions();
    const gate=Promise.withResolvers<void>();
    await page.route("**/auto-note/state",async route=>{await gate.promise;await route.continue();});
    await star.press("Enter");
    await expect(star).toHaveAttribute("aria-busy","true");await expect(star).toBeDisabled();
    await expect(controls.getByText("正在更新收藏…")).toHaveCount(0);
    assert.deepEqual(await positions(),before);
    await page.clock.runFor(350);
    await expect(controls.getByRole('status').filter({hasText:'正在更新收藏…'}).locator('svg')).toBeVisible();
    assert.deepEqual(await positions(),before);gate.resolve();
    await expect(page.getByRole("button",{name:"取消收藏",exact:true})).toHaveAttribute("aria-pressed","true");
    assert.deepEqual(await positions(),before);
    const unstar=page.getByRole("button",{name:"取消收藏",exact:true});
    await unstar.press("Enter");
    await expect(star).toHaveAttribute("aria-pressed","false");
    await expect(controls.getByText("正在更新收藏…")).toHaveCount(0);
    await expect(feedback).not.toContainText("已收藏文章");
    await page.unroute("**/auto-note/state");
    const statusGate=Promise.withResolvers<void>();
    await page.route("**/auto-note/state",async route=>{await statusGate.promise;await route.continue();});
    await status.selectOption("read");
    await expect(status).toHaveAttribute('aria-busy','true');
    await page.clock.runFor(350);
    await expect(controls.getByRole('status').filter({hasText:'正在更新阅读状态…'}).locator('svg')).toBeVisible();
    assert.deepEqual(await positions(),before);statusGate.resolve();
    await expect(status).toHaveValue("read");
    await expect(status).toBeEnabled();assert.deepEqual(await positions(),before);
    await expect(feedback).not.toContainText("已取消收藏");
    await expect(feedback).toContainText("保存结果未确认");
    await page.clock.runFor(6100);
    await expect(feedback).toBeEmpty();
    await expect(win.getByRole("alert")).toContainText("保存结果未确认");
    await expect(field).toHaveValue("未提交的文字");
    request.fail=false;
    await button("重试").click();
    await expect(win.getByText("已同步",{exact:true})).toBeVisible();await expect(feedback).toHaveText("已保存");
    await page.clock.runFor(2600);await expect(feedback).toBeEmpty();
    await field.fill("继续写");await field.press("Control+s");
    await expect(button("立即保存")).toBeDisabled();
    await expect(win.getByText("已同步",{exact:true})).toBeVisible();await expect(feedback).toHaveText("已保存");
    await expect(field).toBeFocused();
  }finally{await fixture.stop();}
});

test("whole note save feedback waits for confirmation and reports each edit only once",async()=>{
  const fixture=await articleNoteFixture(),delayed=Promise.withResolvers<void>();
  const {page,open,field,button,win,writes,request}=fixture;
  try{
    await page.clock.install();await open();
    await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+2000)));
    const feedback=page.getByRole("status",{name:"操作提示"});
    await field.fill("改完又撤回");await field.fill("");await button("阅读").click();
    await expect(feedback).toBeEmpty();assert.equal(writes.length,0);
    await button("编辑").click();await field.fill("自动保存完成");
    await page.clock.runFor(1000);await expect(win.getByText("已同步",{exact:true})).toBeVisible();
    await expect(feedback).toBeEmpty();
    await button("阅读").click();await expect(feedback).toHaveText("已为您自动保存");
    await page.clock.runFor(2600);await button("编辑").click();
    await button("最小化").click();await button("还原").click();await expect(feedback).toBeEmpty();
    await field.fill("修改后手动保存");await button("立即保存").click();
    await expect(feedback).toHaveText("已保存");
    const saveIcon=button("立即保存").locator("svg");
    const check=await toastIcon(page,"已保存").innerHTML();
    await expect.poll(()=>saveIcon.innerHTML()).toBe(check);
    await page.clock.runFor(1600);await expect.poll(()=>saveIcon.innerHTML()).not.toBe(check);
    await button("阅读").click();await expect(feedback).toHaveText("已保存");
    await page.clock.runFor(2600);await button("编辑").click();
    request.wait=delayed.promise;
    await field.fill("旧请求");await page.clock.runFor(1000);await expect.poll(()=>writes.length).toBe(3);
    await field.fill("关闭前最后修改");await button("关闭").click();
    await expect(win).toHaveCount(0);await expect(feedback).toBeEmpty();
    delayed.resolve();await expect(feedback).toHaveText("已为您自动保存");
    assert.equal(fixture.note.text,"关闭前最后修改");assert.equal(writes.length,4);
    await page.clock.runFor(2600);
    await page.getByRole("button",{name:"编辑笔记",exact:true}).click();
    await field.fill("已同步的初稿");await page.clock.runFor(1000);
    await expect(win.getByText("已同步",{exact:true})).toBeVisible();
    request.fail=true;await field.fill("本次保存失败");await button("关闭").click();
    await expect(feedback).toHaveText("笔记保存结果未确认，草稿已保留");
    await page.getByRole("button",{name:"编辑笔记",exact:true}).click();
    await expect(field).toHaveValue("本次保存失败");
    await expect(win.getByRole("alert")).toContainText("保存结果未确认");
  }finally{delayed.resolve();await fixture.stop();}
});

test("whole note manual save keeps its feedback when the window closes before confirmation",async()=>{
  const fixture=await articleNoteFixture(),delayed=Promise.withResolvers<void>();
  const {page,open,field,button,win,writes,request}=fixture;
  try{
    await page.clock.install();await open();
    await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+2000)));
    const feedback=page.getByRole("status",{name:"操作提示"});
    await field.fill("先同步");await page.clock.runFor(1000);
    await expect(win.getByText("已同步",{exact:true})).toBeVisible();
    request.wait=delayed.promise;
    await field.fill("手动保存后立即关闭");await field.press("Control+s");
    await expect.poll(()=>writes.length).toBe(2);
    await button("关闭").click();await expect(win).toHaveCount(0);
    await expect(feedback).toBeEmpty();
    delayed.resolve();await expect(feedback).toHaveText("已保存");
    await page.clock.runFor(2600);await expect(feedback).toBeEmpty();
    assert.equal(fixture.note.text,"手动保存后立即关闭");assert.equal(writes.length,2);
  }finally{delayed.resolve();await fixture.stop();}
});

test("whole notes coalesce typing, save during continuous input and serialize shortcuts with slow writes",async()=>{
  const fixture=await articleNoteFixture();
  const {page,win,field,button,open,note,writes,request}=fixture;
  const delayed=Promise.withResolvers<void>();
  try{
    await page.clock.install();
    await open();
    await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+2000)));
    await field.fill("初稿");await expect(win.getByText("未保存",{exact:true})).toBeVisible();
    await page.clock.runFor(900);
    await field.fill("第一段");
    await page.clock.runFor(999);
    assert.deepEqual(writes,[]);
    await page.clock.runFor(1);
    await expect.poll(()=>note.text).toBe("第一段");
    await expect(win.locator(".note-window-status")).toHaveText("已同步");
    await expect(field).toBeFocused();
    assert.equal(note.text,"第一段");
    const rechecked=page.waitForResponse(response=>response.url().endsWith("/api/admin/me"));
    await field.evaluate((el:HTMLTextAreaElement)=>{
      el.setSelectionRange(1,2);
      window.dispatchEvent(new Event("focus"));
    });
    await rechecked;
    await expect(field).toBeFocused();
    assert.deepEqual(await field.evaluate((el:HTMLTextAreaElement)=>[el.selectionStart,el.selectionEnd]),[1,2]);
    for(let n=0;n<20;n++){
      await field.fill("持续输入"+n);
      await page.clock.runFor(750);
    }
    await expect.poll(()=>note.version).toBe(2);
    await expect(win.locator(".note-window-status")).toHaveText("已同步");
    assert.equal(note.text,"持续输入19");
    await expect(page.getByRole("status",{name:"操作提示"})).toBeEmpty();
    request.wait=delayed.promise;
    await field.fill("先保存");await field.press("Control+s");
    await expect.poll(()=>writes.length).toBe(3);
    await field.fill("在保存期间改过");await field.press("Meta+s");await field.press("Control+s");
    await expect(win.locator(".note-window-status")).toHaveText("保存中…");
    assert.equal(writes.length,3);
    delayed.resolve();
    await expect.poll(()=>note.version).toBe(4);
    assert.deepEqual(writes.slice(2),[{expectedVersion:2,text:"先保存"},{expectedVersion:3,text:"在保存期间改过"}]);
    await expect(field).toHaveValue("在保存期间改过");
    await expect(field).toBeFocused();
    await field.press("Control+s");await page.clock.runFor(16000);
    await expect(button("立即保存")).toBeDisabled();
    assert.equal(writes.length,4);
    await field.fill("");await button("最小化").click();
    await expect.poll(()=>note.version).toBe(5);
    await expect(page.getByRole("status",{name:"操作提示"})).toHaveText("已为您自动保存");
    assert.equal(note.text,"");
    await button("还原").click();
    for(let n=0;n<20;n++){
      await field.dispatchEvent("compositionstart");
      await field.fill("待选字"+n);
      await page.clock.runFor(750);
      await field.dispatchEvent("compositionend");
      await field.fill("输入完成"+n);
    }
    assert.equal(writes.length,5);
    await page.clock.runFor(5);
    await expect.poll(()=>note.version).toBe(6);
    assert.equal(note.text,"输入完成19");
    // 等编辑器收到响应，再推进超过请求超时的模拟时间。
    await expect(win.locator(".note-window-status")).toHaveText("已同步");
    await expect(win.getByRole("alert")).toHaveCount(0);
    await page.clock.fastForward(60000);
    await field.fill("暂停一分钟后继续");await page.clock.runFor(1000);
    const feedback=page.getByRole("status",{name:"操作提示"});
    await expect.poll(()=>note.version).toBe(7);await expect(win.getByText("已同步",{exact:true})).toBeVisible();
    await expect(feedback).toBeEmpty();
    await page.clock.runFor(2600);
    await expect(feedback).toBeEmpty();
    await field.press("Control+s");
    await expect(feedback).toBeEmpty();
  }finally{delayed.resolve();await fixture.stop();}
});

test("whole notes recover a failed draft only in its session, compare stale content and retry without losing edits",async()=>{
  const fixture=await articleNoteFixture();
  const {page,win,field,button,open,note,writes,session,request}=fixture;
  try{
    await open();
    request.fail=true;
    await field.fill("本机待恢复内容");
    await button("立即保存").click();
    await expect(win.getByRole("alert")).toContainText("保存结果未确认");
    await expect(button("立即保存").locator("..")).toHaveAttribute("data-tip","保存结果未确认");
    await expect(page.getByRole("status",{name:"操作提示"})).toContainText("笔记保存结果未确认");
    await page.waitForTimeout(1100);
    assert.equal(writes.length,1);
    const stored=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
    assert(!stored.includes("本机待恢复内容")&&!stored.includes(session.csrf));
    page.once("dialog",dialog=>dialog.accept());await page.reload();
    await page.getByRole("button",{name:"笔记（有草稿）"}).click();
    await expect(field).toHaveValue("");
    await expect(win.getByText("本机待恢复内容",{exact:true})).toBeVisible();
    await page.waitForTimeout(1200);assert.equal(writes.length,1);
    await button("恢复草稿").click();await expect(field).toHaveValue("本机待恢复内容");
    await expect(win.getByRole("alert")).toContainText("保存结果未确认");
    await field.fill("恢复后继续写");
    request.fail=false;
    await button("重试").click();
    await expect.poll(()=>note.text).toBe("恢复后继续写");
    await expect(win.locator(".note-window-status")).toHaveText("已同步");
    assert.equal(note.text,"恢复后继续写");
    await open();await expect(button("恢复草稿")).toHaveCount(0);
    request.fail=true;
    await field.fill("过期草稿");await field.press("Control+s");
    await expect(win.getByRole("alert")).toContainText("保存结果未确认");
    note.text="另一个窗口新内容";note.version++;
    page.once("dialog",dialog=>dialog.accept());await open();
    request.fail=false;
    await button("恢复草稿").click();
    await expect(field).toHaveValue("过期草稿");
    await expect(win.getByText("另一个窗口新内容",{exact:true})).toBeVisible();
    await page.waitForTimeout(1100);
    assert.equal(writes.length,4);
    page.once("dialog",dialog=>dialog.accept());await button("采用已保存的笔记").click();
    await expect(field).toHaveValue("另一个窗口新内容");
    request.fail=true;
    await field.fill("仅限本次会话");await field.press("Control+s");
    await expect(win.getByRole("alert")).toContainText("保存结果未确认");
    session.csrf="fixture-new-session";
    page.once("dialog",dialog=>dialog.accept());await open();
    await expect(button("恢复草稿")).toHaveCount(0);
    assert(!(await page.content()).includes("仅限本次会话"));
  }finally{await fixture.stop();}
});

test("whole notes preserve manual saving without storage and reject late updates on session expiry",async()=>{
  const fixture=await articleNoteFixture(),delayed=Promise.withResolvers<void>();
  const {page,win,field,button,open,writes,session,request}=fixture;
  try{
    await page.addInitScript(()=>Object.defineProperty(window,"localStorage",{get(){throw new Error("unavailable");}}));
    await open();
    await field.fill("无本机存储");
    await expect(win.getByRole("alert")).toContainText("无法在本机暂存");
    await button("立即保存").click();
    await expect(win.locator(".note-window-status")).toHaveText("已同步");
    request.wait=delayed.promise;
    await field.fill("迟到的私人内容");await button("立即保存").click();
    await expect.poll(()=>writes.length).toBe(2);
    await field.fill("不得补交");
    session.active=false;
    await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await expect(win).toHaveCount(0);
    delayed.resolve();
    await page.waitForTimeout(1200);
    assert.equal(writes.length,2);
    await expect(page.getByRole("status",{name:"操作提示"})).toBeEmpty();
    assert(!(await page.content()).includes("迟到的私人内容"));
  }finally{delayed.resolve();await fixture.stop();}
});

test("private notes keep a conflicting draft and disappear when the session ends",async()=>{
  let note={articleId:"private-ui",text:"server note",version:1,updatedAt:null};
  let state={articleId:"private-ui",starred:false,status:"to-read",version:0,updatedAt:null};
  const article={id:"private-ui",title:"Private reading UI",summary:null,source:{id:"ui",name:"UI"},author:null,links:{original:"https://example.com"},
    publishedAt:null,discoveredAt:"2026-10-27T02:00:00Z",timelineAt:"2026-10-27T02:00:00Z",category:null,tags:[],
    engagement:{views:0,likes:0},bodyState:{status:"not-permitted",bodyRevision:null,refreshPending:false,issues:[]},body:null,intro:null,related:[],topics:[]};
  const browser=await chromium.launch();let web:WebServer|undefined;
  try {
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==="/api/site/items/private-ui")return article;
      if(url.pathname.startsWith("/api/admin/")) {
        if(!req.headers.cookie?.includes("testowner=1")){res.statusCode=401;return {code:"unauthorized"};}
        if(url.pathname==="/api/admin/me")return {name:"Owner",csrf:"test-csrf"};
        if(url.pathname==="/api/admin/reader/articles/private-ui"&&req.method==="GET")return {state,note};
        if(req.method==="PUT"||req.method==="PATCH"){
          assert.equal(req.headers["x-csrf-token"],"test-csrf");
          let text="";for await(const chunk of req)text+=chunk;
          const patch=JSON.parse(text);
          if(url.pathname.endsWith("/note")){
            if(patch.expectedVersion!==note.version){res.statusCode=409;return {detail:"冲突"};}
            return note={...note,text:patch.text,version:note.version+1};
          }
          if(patch.expectedVersion!==state.version){res.statusCode=409;return {detail:"冲突"};}
          return state={...state,...patch,version:state.version+1};
        }
      }
    }));
    const context=await browser.newContext();
    await context.addCookies([{name:"testowner",value:"1",url:web.origin}]);
    const first=await context.newPage(),second=await context.newPage();
    await visit(first,web.origin+"/items/private-ui");await visit(second,web.origin+"/items/private-ui");
    await expect(first.getByText("server note",{exact:true})).toBeVisible();
    await first.getByRole("button",{name:"编辑笔记",exact:true}).click();
    const firstWin=first.getByRole("dialog",{name:"文章笔记",exact:true});
    await expect(firstWin.getByLabel("文章笔记")).toHaveValue("server note");
    await firstWin.getByLabel("文章笔记").fill("first saved");
    await firstWin.getByRole("button",{name:"立即保存",exact:true}).click();
    await expect(firstWin.locator(".note-window-status")).toHaveText("已同步");
    await second.getByRole("button",{name:"编辑笔记",exact:true}).click();
    const secondWin=second.getByRole("dialog",{name:"文章笔记",exact:true});
    await secondWin.getByLabel("文章笔记").fill("second unsaved draft");
    await secondWin.getByRole("button",{name:"立即保存",exact:true}).click();
    await expect(secondWin.getByRole("alert")).toContainText("冲突");
    await expect(secondWin.getByLabel("文章笔记")).toHaveValue("second unsaved draft");
    await secondWin.getByRole("button",{name:"查看差异",exact:true}).click();
    await expect(secondWin.getByText("first saved",{exact:true})).toBeVisible();
    await expect(secondWin.getByLabel("文章笔记")).toHaveValue("second unsaved draft");
    await secondWin.getByLabel("文章笔记").fill("keep for review");
    await secondWin.getByLabel("文章笔记").press("Control+s");
    await second.waitForTimeout(1200);
    assert.equal(note.text,"first saved");
    await secondWin.getByRole("button",{name:"用当前草稿覆盖"}).click();
    await expect.poll(()=>note.text).toBe("keep for review");
    await context.clearCookies();await second.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await expect(secondWin).toHaveCount(0);
    assert.ok(!(await second.content()).includes("second unsaved draft"));
  } finally {await browser.close();await web?.stop();}
});

test('private reading keeps body and notes together, protects drafts and restores library filters',async()=>{
  let note={articleId:'daily-ui',text:'Saved note',version:1,updatedAt:null};
  const state={articleId:'daily-ui',starred:true,status:'reading',version:1,updatedAt:null};
  const picture='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1800" height="900"><rect width="1800" height="900" fill="white"/></svg>').toString('base64');
  const snapshot={id:'daily-snapshot',articleId:'daily-ui',title:'Daily reading',sourceName:'Source',author:'Author',publishedAt:null,discoveredAt:'2026-10-28T00:00:00Z',bodyRevision:2,createdAt:'2026-10-28T00:00:00Z',status:'partial',quality:'partial',issues:[{kind:'missing-figure',message:'图表需对照原文'}],resources:[],bodyHtml:`<p>Private body in the reading page.</p><img src="${picture}" alt="Private diagram">`,originalUrl:'https://example.com/daily'};
  const browser=await chromium.launch();let web:WebServer|undefined;
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/categories')return {items:[{id:'uncategorized',name:'待分类'}]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
      if(url.pathname.startsWith('/api/admin/')){
        if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {code:'unauthorized'};}
        if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
        if(url.pathname==='/api/admin/reader/views'&&req.method==='GET')return {items:[]};
        if(url.pathname==='/api/admin/reader/library'){if([...url.searchParams.values()].some(value=>value==='')){res.statusCode=400;return {detail:'empty filter'};}return {items:[{id:'daily-ui',title:'Daily reading',source:'Source',category:null,topicSlugs:[],classificationVersion:0,state,matches:[]}],nextCursor:null,filters:{sources:[],categories:[{id:'uncategorized',name:'待分类'}],topics:[]}};}
        if(url.pathname==='/api/admin/reader/snapshots/daily-snapshot')return snapshot;
        if(req.method==='PUT'){let body='';for await(const chunk of req)body+=chunk;note={...note,text:JSON.parse(body).text,version:note.version+1};return note;}
        if(url.pathname==='/api/admin/reader/articles/daily-ui')return {article:{id:'daily-ui',title:'Daily reading',classificationVersion:0,category:null,topicSlugs:[]},state,note,currentSnapshot:snapshot};
      }
    }));
    const context=await browser.newContext({viewport:{width:1024,height:800}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();
    await visit(page,web.origin+'/admin/reader/articles/daily-ui');
    await expect(page.getByText('Private body in the reading page.',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'重试缺失图片'})).toHaveCount(0);
    await page.getByRole('button',{name:'编辑笔记',exact:true}).click();
    const noteWin=page.getByRole('dialog',{name:'文章笔记',exact:true});
    await noteWin.getByLabel('文章笔记').fill('Unfinished draft');
    await expect(noteWin.getByRole('button',{name:'立即保存',exact:true})).toBeEnabled();
    await expect(noteWin.locator('.note-window-status')).toHaveText("未保存");
    await page.getByRole('link',{name:'私人书库',exact:true}).first().click();
    await expect(page).toHaveURL(web.origin+'/admin/reader');
    assert.equal(note.text,'Unfinished draft');
    await visit(page,web.origin+'/admin/reader?q=memory&starred=true&status=reading&cursor=daily-return');
    await page.getByRole('link',{name:'Daily reading',exact:true}).click();await expect.poll(()=>new URL(page.url()).pathname).toBe('/admin/reader/articles/daily-ui');
    const back=page.locator('section.private-reading-page').getByRole('link',{name:'私人书库',exact:true}).first();await expect(back).toBeVisible();await back.click();await expect.poll(()=>new URL(page.url()).pathname).toBe('/admin/reader');
    assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),{q:'memory',starred:'true',status:'reading',cursor:'daily-return'});await expect(page.getByRole('link',{name:'Daily reading',exact:true})).toBeVisible();
    const more=page.locator('summary').filter({hasText:/^更多筛选$/});await expect(page.getByRole('combobox',{name:'收藏',exact:true})).toBeHidden();await more.click();
    await expect(page.getByRole('combobox',{name:'收藏',exact:true})).toHaveValue('true');await expect(page.getByRole('combobox',{name:'阅读状态',exact:true})).toHaveValue('reading');
    await page.reload();await expect(page.getByRole('combobox',{name:'收藏',exact:true})).toBeHidden();await more.click();
    await expect(page.getByRole('combobox',{name:'收藏',exact:true})).toHaveValue('true');await expect(page.getByRole('combobox',{name:'阅读状态',exact:true})).toHaveValue('reading');
    await page.getByRole('combobox',{name:'阅读状态',exact:true}).selectOption('read');
    await expect.poll(()=>new URL(page.url()).searchParams.get('status')).toBe('read');
    await expect(page.getByRole('combobox',{name:'阅读状态',exact:true})).toHaveValue('read');
    await page.getByRole('combobox',{name:'收藏',exact:true}).selectOption('');await expect.poll(()=>new URL(page.url()).searchParams.get('starred')).toBeNull();await expect.poll(()=>new URL(page.url()).searchParams.get('status')).toBe('read');
    await page.getByRole('combobox',{name:'阅读状态',exact:true}).selectOption('');await expect.poll(()=>new URL(page.url()).searchParams.get('status')).toBeNull();
    await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('');await expect.poll(()=>new URL(page.url()).searchParams.get('q')).toBe('memory');
    await page.getByRole('link',{name:'清除筛选',exact:true}).click();await expect(page).toHaveURL(web.origin+'/admin/reader');await expect(page.getByRole('heading',{name:'私人书库',exact:true})).toBeVisible();
    await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('');await expect(page.getByRole('combobox',{name:'阅读状态',exact:true})).toBeVisible();await page.reload();await expect(page.getByRole('combobox',{name:'阅读状态',exact:true})).toBeHidden();
    for(const route of ['/admin/reader/articles/daily-ui','/admin/reader/snapshots/daily-snapshot']){
      await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);await visit(page,web.origin+route);
      await expect(page.getByText('Private body in the reading page.',{exact:true})).toBeVisible();
      await page.getByRole('button',{name:'编辑笔记',exact:true}).click();
      const draftWin=page.getByRole('dialog',{name:'文章笔记',exact:true});
      const version=note.version;
      await draftWin.getByLabel('文章笔记').fill('Private session draft '+version);
      await draftWin.getByRole('button',{name:'关闭',exact:true}).click();
      await expect.poll(()=>note.version).toBe(version+1);
      await expect(page.getByText('Private session draft '+version,{exact:true})).toBeVisible();
      const source=page.getByRole('button',{name:'查看大图：Private diagram',exact:true}),viewer=page.getByRole('dialog');
      await source.click();await viewer.getByRole('button',{name:'原尺寸',exact:true}).click();await page.keyboard.press('Escape');await expect(viewer).toHaveCount(0);await expect(source).toBeFocused();
      await source.click();await viewer.getByRole('button',{name:'原尺寸',exact:true}).click();
      await context.clearCookies();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await expect(page).toHaveURL(/\/admin\/login/);await expect(page.getByText('Private body in the reading page.',{exact:true})).toHaveCount(0);await expect(page.getByLabel('文章笔记')).toHaveCount(0);
      await expect(viewer).toHaveCount(0);await expect.poll(()=>page.evaluate(src=>[...document.images].filter(img=>img.src===src).length,picture)).toBe(0);
    }
  }finally{await browser.close();await web?.stop();}
});

test('private library combines keywords and six filters through refresh, pagination and clearing without leaking snippets',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  try{
    web=await startWebServer(fakeApi((url,res,req)=>{
      if(url.pathname.startsWith('/api/admin/')){
        if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
        if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
        if(url.pathname==='/api/admin/reader/views'&&req.method==='GET')return {items:[]};
        if(url.pathname==='/api/admin/reader/library'){
          if([...url.searchParams.values()].some(v=>v==='')){res.statusCode=400;return {detail:'empty filter'};}
          const cursor=url.searchParams.get('cursor');return {items:cursor==='empty-private-page'?[]:[{id:'book',title:cursor?'Next private article':'Private article',source:'Source',category:'agents',topicSlugs:['mcp'],withdrawn:false,classificationVersion:0,state:{starred:true,status:'reading'},matches:url.searchParams.has('q')?[{field:'body',snippet:'memory & tools'},{field:'note',snippet:'memory <img src=x onerror=alert(1)> private thought'}]:[]}],nextCursor:cursor==='next-private-page'?'empty-private-page':cursor?null:'next-private-page',filters:{sources:[{id:'source',name:'Source'}],categories:[{id:'uncategorized',name:'待分类'},{id:'agents',name:'智能体工程'}],topics:[{slug:'mcp',name:'MCP 与工具调用',definition:'Tools'}]}};
        }
      }
    }));
    const context=await browser.newContext({viewport:{width:1024,height:800}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();
    await visit(page,web.origin+'/admin/reader?cursor=old-private-page&limit=7');
    const more=page.locator('summary').filter({hasText:/^更多筛选$/}),search=page.getByRole('searchbox',{name:'关键词',exact:true});
    const favorite=page.getByRole('combobox',{name:'收藏',exact:true}),status=page.getByRole('combobox',{name:'阅读状态',exact:true}),hasNote=page.getByRole('combobox',{name:'笔记',exact:true}),sort=page.getByRole('button',{name:/^排序 · /});
    for(const name of ['来源','类别','主题']){const control=page.getByRole('combobox',{name,exact:true});await expect(control).toBeVisible();await expect(control).toHaveCount(1);}
    await expect(search).toBeVisible();await expect(search).toHaveCount(1);await expect(sort).toBeVisible();await expect(more).toBeVisible();
    for(const control of [favorite,status,hasNote])await expect(control).toBeHidden();
    await expect(page.getByRole('button',{name:'筛选',exact:true})).toHaveCount(0);
    await search.fill('memory MCP');
    await page.getByRole('combobox',{name:'来源',exact:true}).selectOption('source');await expect.poll(()=>new URL(page.url()).searchParams.get('sourceId')).toBe('source');
    assert.equal(new URL(page.url()).searchParams.has('q'),false);assert.equal(new URL(page.url()).searchParams.has('cursor'),false);assert.equal(new URL(page.url()).searchParams.get('limit'),'7');await expect(search).toHaveValue('memory MCP');
    await page.getByRole('combobox',{name:'类别',exact:true}).selectOption('agents');await expect.poll(()=>new URL(page.url()).searchParams.get('category')).toBe('agents');assert.equal(new URL(page.url()).searchParams.get('sourceId'),'source');assert.equal(new URL(page.url()).searchParams.has('q'),false);
    await page.getByRole('combobox',{name:'主题',exact:true}).selectOption('mcp');await expect.poll(()=>new URL(page.url()).searchParams.get('topic')).toBe('mcp');assert.equal(new URL(page.url()).searchParams.get('category'),'agents');assert.equal(new URL(page.url()).searchParams.get('sourceId'),'source');
    await more.click();for(const control of [favorite,status,hasNote])await expect(control).toHaveCount(1);await favorite.selectOption('true');await expect.poll(()=>new URL(page.url()).searchParams.get('starred')).toBe('true');assert.equal(new URL(page.url()).searchParams.get('topic'),'mcp');
    await status.selectOption('reading');await expect.poll(()=>new URL(page.url()).searchParams.get('status')).toBe('reading');assert.equal(new URL(page.url()).searchParams.get('starred'),'true');await hasNote.selectOption('true');await expect.poll(()=>new URL(page.url()).searchParams.get('hasNote')).toBe('true');await expect(search).toHaveValue('memory MCP');
    await more.click();await page.setViewportSize({width:1280,height:800});
    await expect(more).toBeVisible();await expect(favorite).toBeVisible();await expect(status).toBeVisible();await expect(favorite).toHaveCount(1);await expect(status).toHaveCount(1);await expect(hasNote).toBeHidden();await more.click();await expect(hasNote).toHaveCount(1);await expect(hasNote).toHaveValue('true');await more.click();
    await page.setViewportSize({width:1920,height:900});await expect(more).toHaveCount(0);
    for(const control of [favorite,status,hasNote]){await expect(control).toBeVisible();await expect(control).toHaveCount(1);}
    for(const name of ['来源','类别','主题']){const control=page.getByRole('combobox',{name,exact:true});await expect(control).toBeVisible();await expect(control).toHaveCount(1);}
    await expect(search).toBeVisible();await expect(search).toHaveCount(1);await expect(sort).toBeVisible();await hasNote.focus();
    await page.setViewportSize({width:1024,height:800});await expect(more).toBeVisible();for(const control of [favorite,status,hasNote]){await expect(control).toBeVisible();await expect(control).toHaveCount(1);}await expect(hasNote).toBeFocused();
    await expect(favorite).toHaveValue('true');await expect(status).toHaveValue('reading');await expect(hasNote).toHaveValue('true');await expect(search).toHaveValue('memory MCP');
    await search.press('Enter');
    await expect.poll(()=>new URL(page.url()).searchParams.get('q')).toBe('memory MCP');await expect(page).toHaveURL(/sourceId=source/);await expect(page.getByRole('combobox',{name:'类别',exact:true})).toBeVisible();
    assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),{limit:'7',sourceId:'source',category:'agents',topic:'mcp',starred:'true',status:'reading',hasNote:'true',q:'memory MCP'});
    await expect(page.getByText('正文：memory & tools',{exact:true})).toBeVisible();await expect(page.getByText('文章笔记：memory <img src=x onerror=alert(1)> private thought',{exact:true})).toBeVisible();assert.equal(await page.locator('img[src="x"]').count(),0);
    await visit(page,page.url());await expect(page.getByRole('combobox',{name:'类别',exact:true})).toBeVisible();await expect(page.getByRole('combobox',{name:'类别',exact:true})).toHaveValue('agents');await expect(favorite).toBeHidden();await more.click();
    await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('memory MCP');
    await page.getByRole('link',{name:'更早的文章',exact:true}).click();
    await expect(page.getByRole('link',{name:'Next private article',exact:true})).toBeVisible();
    await expect(page.getByRole('combobox',{name:'类别',exact:true})).toBeVisible();
    assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),{limit:'7',sourceId:'source',category:'agents',topic:'mcp',starred:'true',status:'reading',hasNote:'true',q:'memory MCP',cursor:'next-private-page'});
    await page.getByRole('link',{name:'更早的文章',exact:true}).click();await expect(page.getByText('这一页已没有符合条件的文章。',{exact:true})).toBeVisible();
    await page.getByRole('link',{name:'回到筛选结果首页',exact:true}).click();await expect(page).toHaveURL(url=>!url.searchParams.has('cursor'));assert.equal(new URL(page.url()).searchParams.get('q'),'memory MCP');await expect(page.getByRole('link',{name:'Private article',exact:true})).toBeVisible();await expect(page.getByRole('combobox',{name:'类别',exact:true})).toBeVisible();
    await search.fill('changed');await search.press('Enter');await expect(page).toHaveURL(/q=changed/);assert.equal(new URL(page.url()).searchParams.has('cursor'),false);
    await page.getByRole('combobox',{name:'类别',exact:true}).selectOption('uncategorized');await expect.poll(()=>new URL(page.url()).searchParams.get('category')).toBe('uncategorized');
    assert.equal(new URL(page.url()).searchParams.get('q'),'changed');assert.equal(new URL(page.url()).searchParams.get('sourceId'),'source');assert.equal(new URL(page.url()).searchParams.get('topic'),'mcp');assert.equal(new URL(page.url()).searchParams.has('cursor'),false);
    await page.getByRole('link',{name:'清除筛选',exact:true}).click();await expect(page).toHaveURL(web.origin+'/admin/reader');await page.reload();await expect(more).toBeVisible();
    for(const name of ['来源','类别','主题'])await expect(page.getByRole('combobox',{name,exact:true})).toHaveValue('');
    for(const control of [favorite,status,hasNote])await expect(control).toBeHidden();await more.click();for(const name of ['收藏','阅读状态','笔记'])await expect(page.getByRole('combobox',{name,exact:true})).toHaveValue('');
    await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('');await expect(page.getByText('正文：memory & tools',{exact:true})).toHaveCount(0);
    await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('memory');await page.getByRole('searchbox',{name:'关键词',exact:true}).press('Enter');await expect(page.getByText('正文：memory & tools',{exact:true})).toBeVisible();
    await search.fill('one two three four five six seven');await search.press('Enter');
    await expect(page.getByRole('alert')).toContainText('最多输入 6 个关键词');await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('one two three four five six seven');await expect(page.getByText('正文：memory & tools',{exact:true})).toBeVisible();
    await context.clearCookies();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page).toHaveURL(/\/admin\/login/);await expect(page.getByText('文章笔记：memory <img src=x onerror=alert(1)> private thought',{exact:true})).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`library date controls preserve drafts and compose saved views, pagination and bulk operations (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,view:SavedReaderView|undefined;const queries:URLSearchParams[]=[],writes:unknown[]=[];
  const filters={sourceId:'source',category:'agents',topic:'mcp',starred:'true',status:'reading',hasNote:'true',sort:'note-updated'};
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/library'){queries.push(new URLSearchParams(url.search));return {items:[{id:'date-book',title:'Dated article',source:'Source',category:'agents',topicSlugs:['mcp'],classificationVersion:0,state:{articleId:'date-book',starred:true,status:'reading',version:3,updatedAt:null},note:null,matches:[]}],nextCursor:url.searchParams.has('cursor')?null:'date-next',filters:{sources:[{id:'source',name:'Source'}],categories:[{id:'agents',name:'智能体工程'}],topics:[{slug:'mcp',name:'MCP',definition:'Tools'}]}};}
      if(url.pathname==='/api/admin/reader/views'){if(req.method==='GET')return {items:view?[view]:[]};let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);return view={id:'date-view',name:body.name,filters:body.filters,version:1,createdAt:'2026-01-02T00:00:00Z',updatedAt:'2026-01-02T00:00:00Z'};}
      if(url.pathname==='/api/admin/reader/state'){let text='';for await(const chunk of req)text+=chunk;writes.push(JSON.parse(text));return {selected:1,changed:1};}
      if(url.pathname==='/api/admin/reader/notes/export.zip'){let text='';for await(const chunk of req)text+=chunk;writes.push(JSON.parse(text));res.setHeader('content-type','application/zip');return res.end('dated notes zip');}
    }));
    const context=await browser.newContext({viewport:{width:1024,height:800},timezoneId:'America/Los_Angeles',acceptDownloads:true});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);await context.addInitScript(()=>{Date.now=()=>Date.parse('2026-01-01T16:30:00Z');});const page=await context.newPage();await visit(page,web.origin+'/admin/reader?'+new URLSearchParams({...filters,q:'original'}));
    const more=page.locator('summary').filter({hasText:/^更多筛选$/}),viewsSummary=page.locator('summary').filter({hasText:/^常用视图$/}),date=page.locator('summary[aria-label^="日期范围"]'),dateField=page.getByRole('combobox',{name:'日期依据',exact:true}),from=page.getByLabel('起始日期',{exact:true}),to=page.getByLabel('结束日期',{exact:true}),sort=page.getByRole('button',{name:/^排序 · /});
    await expect(more).toBeVisible();await expect(date).toBeVisible();await expect(dateField).toBeHidden();await expect(sort).toBeVisible();
    await sort.click();await expect(page.getByRole('menuitemradio',{name:'笔记最近更新',exact:true})).toHaveAttribute('aria-checked','true');await page.keyboard.press('Escape');
    await more.click();await expect(page.getByRole('region',{name:'常用视图',exact:true})).toBeHidden();await viewsSummary.click();
    await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('draft kept');await date.click();const initialDateField=await dateField.inputValue();await dateField.selectOption('note-updated');await page.getByRole('button',{name:'近7天',exact:true}).click();
    await expect(from).toHaveValue('2025-12-27');await expect(to).toHaveValue('2026-01-02');await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('draft kept');assert.equal(queries.length,1,'shortcut only fills the draft');
    await page.getByRole('button',{name:'近30天',exact:true}).click();await expect(from).toHaveValue('2025-12-04');await page.getByRole('button',{name:'近90天',exact:true}).click();await expect(from).toHaveValue('2025-10-05');await page.getByRole('button',{name:'不限日期',exact:true}).click();await expect(from).toHaveValue('');await expect(to).toHaveValue('');await page.getByRole('button',{name:'近7天',exact:true}).click();await dateField.selectOption('note-updated');assert.equal(queries.length,1,'private date shortcuts and date basis only edit the draft');await page.keyboard.press('Escape');await expect(dateField).toBeHidden();assert.equal(new URL(page.url()).searchParams.has('dateFrom'),false);assert.equal(new URL(page.url()).searchParams.has('dateField'),false);
    const status=page.getByRole('combobox',{name:'阅读状态',exact:true});await status.selectOption('read');await expect.poll(()=>new URL(page.url()).searchParams.get('status')).toBe('read');assert.equal(new URL(page.url()).searchParams.get('q'),'original');assert.equal(new URL(page.url()).searchParams.has('dateFrom'),false);assert.equal(new URL(page.url()).searchParams.has('dateField'),false);await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('draft kept');
    await status.selectOption('reading');await expect.poll(()=>new URL(page.url()).searchParams.get('status')).toBe('reading');assert.equal(new URL(page.url()).searchParams.get('q'),'original');assert.equal(new URL(page.url()).searchParams.has('dateFrom'),false);assert.equal(new URL(page.url()).searchParams.has('dateField'),false);
    const beforeKeywordSearch=queries.length;await page.getByRole('searchbox',{name:'关键词',exact:true}).press('Enter');await expect.poll(()=>new URL(page.url()).searchParams.get('q')).toBe('draft kept');await expect.poll(()=>queries.length).toBeGreaterThan(beforeKeywordSearch);assert.equal(new URL(page.url()).searchParams.has('dateFrom'),false);assert.equal(new URL(page.url()).searchParams.has('dateField'),false);assert.equal(queries.at(-1)!.has('dateFrom'),false);await expect(dateField).toBeHidden();
    await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('keyword pending');await date.click();await expect(dateField).toHaveValue(initialDateField);await expect(from).toHaveValue('');await expect(to).toHaveValue('');await dateField.selectOption('note-updated');await page.getByRole('button',{name:'近7天',exact:true}).click();await page.getByRole('button',{name:'应用日期',exact:true}).click();await expect.poll(()=>new URL(page.url()).searchParams.get('dateFrom')).toBe('2025-12-27');await expect(page).toHaveURL(/dateFrom=2025-12-27/);await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('keyword pending');await expect(dateField).toBeHidden();await expect(page.getByRole('region',{name:'常用视图',exact:true})).toBeVisible();
    const applied={...filters,q:'draft kept',dateField:'note-updated',dateFrom:'2025-12-27',dateTo:'2026-01-02'};assert.deepEqual(Object.fromEntries(queries.at(-1)!),applied);await visit(page,page.url());await expect(dateField).toBeHidden();const views=page.getByRole('region',{name:'常用视图',exact:true});await expect(views).toBeHidden();await more.click();await viewsSummary.click();await expect(views).toBeVisible();await date.click();await expect(dateField).toHaveValue('note-updated');await expect(from).toHaveValue('2025-12-27');await expect(to).toHaveValue('2026-01-02');await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('draft kept');
    const beforeCancel=queries.length;await from.fill('2025-12-05');await page.getByRole('button',{name:'取消',exact:true}).click();await expect(dateField).toBeHidden();assert.equal(queries.length,beforeCancel);await date.click();await expect(from).toHaveValue('2025-12-27');await expect(to).toHaveValue('2026-01-02');
    await from.fill('2025-12-06');await page.keyboard.press('Escape');await expect(dateField).toBeHidden();assert.equal(queries.length,beforeCancel);await date.click();await expect(from).toHaveValue('2025-12-27');await expect(to).toHaveValue('2026-01-02');
    await from.fill('2025-12-07');await page.locator('h1').click();await expect(dateField).toBeHidden();await expect(views).toBeVisible();await date.click();await expect(from).toHaveValue('2025-12-27');await expect(to).toHaveValue('2026-01-02');assert.equal(queries.length,beforeCancel);await page.keyboard.press('Escape');
    await date.click();await from.fill('2025-12-08');await page.getByRole('link',{name:'下一页',exact:true}).click();await expect(page).toHaveURL(/cursor=date-next/);await expect(dateField).toBeHidden();assert.deepEqual(Object.fromEntries(queries.at(-1)!),{...applied,cursor:'date-next'});await date.click();await expect(from).toHaveValue('2025-12-27');await expect(to).toHaveValue('2026-01-02');await page.keyboard.press('Escape');await expect(views).toBeVisible();
    const add=page.getByRole('form',{name:'保存常用视图',exact:true});await add.getByLabel('视图名称',{exact:true}).fill('一周笔记');await add.getByRole('button',{name:'保存当前条件为视图',exact:true}).click();await expect(page.getByRole('link',{name:'打开视图：一周笔记',exact:true})).toBeVisible();assert.deepEqual(view!.filters,applied);await expect(page.getByRole('region',{name:'视图：一周笔记',exact:true})).toContainText('2025-12-27');
    await page.evaluate(()=>{Date.now=()=>Date.parse('2026-02-01T00:00:00Z');});await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('view keyword draft');await date.click();await from.fill('2025-12-05');await page.getByRole('link',{name:'打开视图：一周笔记',exact:true}).click();await expect(page).not.toHaveURL(/cursor=/);assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),applied,'saved dates stay fixed when today changes');await expect(dateField).toBeHidden();await expect(views).toBeVisible();await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('draft kept');await date.click();await expect(dateField).toHaveValue('note-updated');await expect(from).toHaveValue('2025-12-27');await expect(to).toHaveValue('2026-01-02');await page.keyboard.press('Escape');
    await page.getByRole('checkbox',{name:'选择 Dated article',exact:true}).check();const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出所选文章笔记 Markdown（ZIP）',exact:true}).click();await download;assert.deepEqual(writes,[{articleIds:['date-book']}]);await expect(page.getByRole('checkbox',{name:'选择 Dated article',exact:true})).toBeChecked();
    await page.getByRole('button',{name:'批量整理',exact:true}).click();const organizer=page.getByRole('dialog');await expect(organizer).toBeVisible();await organizer.getByRole('radio',{name:'收藏与阅读状态',exact:true}).check();await organizer.getByRole('combobox',{name:'批量阅读状态',exact:true}).selectOption('read');await organizer.getByRole('button',{name:'检查批量变更',exact:true}).click();assert.equal(writes.length,1);await organizer.getByRole('button',{name:'确认整理1篇',exact:true}).click();await expect(organizer).toHaveCount(0);await expect(page.getByRole('checkbox',{name:'选择 Dated article',exact:true})).not.toBeChecked();assert.deepEqual(writes[1],{articles:[{id:'date-book',expectedVersion:3}],status:'read'});assert.deepEqual(Object.fromEntries(queries.at(-1)!),applied);
    for(const width of [320,390,1440]){await page.setViewportSize({width,height:850});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),`${engine.name()} ${width}: no horizontal overflow`);}
    await page.getByRole('checkbox',{name:'选择 Dated article',exact:true}).check();await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('keyword pending');await date.click();const beforeClear=queries.length;await page.getByRole('button',{name:'不限日期',exact:true}).click();await expect(from).toHaveValue('');await expect(to).toHaveValue('');await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('keyword pending');assert.equal(queries.length,beforeClear,'unlimited date only fills the draft');assert.equal(new URL(page.url()).searchParams.get('dateFrom'),'2025-12-27');await page.getByRole('button',{name:'应用日期',exact:true}).click();await expect.poll(()=>new URL(page.url()).searchParams.has('dateFrom')).toBe(false);await expect(dateField).toBeHidden();await expect(page.getByRole('checkbox',{name:'选择 Dated article',exact:true})).not.toBeChecked();assert.equal(queries.at(-1)!.has('dateFrom'),false);assert.equal(queries.at(-1)!.has('dateTo'),false);assert.equal(queries.at(-1)!.has('dateField'),false);assert.equal(queries.at(-1)!.get('q'),'draft kept');assert.equal(queries.at(-1)!.get('status'),'reading');
  }finally{await browser.close();await web?.stop();}
});

test('note review keeps applied filters, shows saved plain text and stores sorting in named views',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;let view:SavedReaderView|undefined;
  const filters={q:'memory',sourceId:'source',category:'agents',topic:'mcp',starred:'true',status:'reading'},queries:string[]=[];
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/library'){queries.push(url.search);return {items:[{id:'review-book',title:'Review article',source:'Source',category:'agents',topicSlugs:['mcp'],classificationVersion:0,state:{articleId:'review-book',starred:true,status:'reading',version:1,updatedAt:null},note:{snippet:'Saved <img src=x> private thought',updatedAt:'2026-10-29T01:02:03Z'},matches:[]}],nextCursor:url.searchParams.has('cursor')?null:'review-next',filters:{sources:[{id:'source',name:'Source'}],categories:[{id:'agents',name:'智能体工程'}],topics:[{slug:'mcp',name:'MCP',definition:'Tools'}]}};}
      if(url.pathname==='/api/admin/reader/views'){if(req.method==='GET')return {items:view?[view]:[]};let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);return view={id:'review-view',name:body.name,filters:body.filters,version:1,createdAt:'2026-10-29T00:00:00Z',updatedAt:'2026-10-29T00:00:00Z'};}
    }));
    const context=await browser.newContext({viewport:{width:320,height:800}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader?'+new URLSearchParams({...filters,cursor:'old-page',limit:'7'}));
    await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('Unapplied draft');await page.getByRole('link',{name:'笔记回顾',exact:true}).click();await expect(page.getByRole('heading',{name:'私人笔记回顾',exact:true})).toBeVisible();const applied={...filters,hasNote:'recorded',sort:'note-updated'};assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),applied);
    await expect(page.getByText('文章笔记：Saved <img src=x> private thought',{exact:true})).toBeVisible();await expect(page.locator('time')).toHaveAttribute('datetime','2026-10-29T01:02:03Z');assert.equal(await page.locator('img[src=x]').count(),0);
    const more=page.locator('summary').filter({hasText:/^更多筛选$/}),noteFilter=page.getByRole('combobox',{name:'笔记',exact:true}),sort=page.getByRole('button',{name:/^排序 · /});await expect(noteFilter).toBeHidden();await expect(sort).toBeVisible();await more.click();await expect(noteFilter).toHaveValue('recorded');await sort.click();await expect(page.getByRole('menuitemradio',{name:'笔记最近更新',exact:true})).toHaveAttribute('aria-checked','true');await page.keyboard.press('Escape');await page.getByRole('link',{name:'下一页',exact:true}).click();await expect(page).toHaveURL(/cursor=review-next/);await expect(noteFilter).toBeVisible();
    await page.locator('summary').filter({hasText:/^常用视图$/}).click();const add=page.getByRole('form',{name:'保存常用视图',exact:true});await add.getByRole('textbox',{name:'视图名称',exact:true}).fill('复习笔记');await add.getByRole('button',{name:'保存当前条件为视图',exact:true}).click();await expect(page.getByRole('link',{name:'打开视图：复习笔记',exact:true})).toBeVisible();assert.deepEqual(view!.filters,applied);await page.getByRole('link',{name:'打开视图：复习笔记',exact:true}).click();await expect(page).not.toHaveURL(/cursor=|limit=/);
    if(!(await noteFilter.isVisible())){await expect(more).toBeVisible();await more.click();}await expect(noteFilter).toBeVisible();await noteFilter.selectOption('false');await expect.poll(()=>new URL(page.url()).searchParams.get('hasNote')).toBe('false');const afterNoteFilter=queries.length;await sort.click();await expect(page.getByRole('menuitemradio',{name:'笔记最近更新',exact:true})).toHaveAttribute('aria-checked','true');await page.getByRole('menuitemradio',{name:'收录时间（从新到旧）',exact:true}).click();await expect.poll(()=>queries.length).toBeGreaterThan(afterNoteFilter);await expect.poll(()=>new URL(page.url()).searchParams.get('sort')??'collected').toBe('collected');await expect(sort).toBeVisible();await expect(page).toHaveURL(/hasNote=false/);assert.equal(new URL(page.url()).searchParams.get('q'),'memory');assert.equal(new URL(page.url()).searchParams.get('sort')??'collected','collected');assert.equal(new URLSearchParams(queries.at(-1)!).get('sort')??'collected','collected');
    await context.clearCookies();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page).toHaveURL(/\/admin\/login/);await expect(page.getByText('文章笔记：Saved <img src=x> private thought',{exact:true})).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

test('batch note download sends selected ids once and keeps classification and state drafts after success or failure',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,fail=0,expired=false,release:(()=>void)|undefined;const requests:unknown[]=[],writes:string[]=[];let reads=0;
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;if(expired||!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/views')return {items:[]};
      if(url.pathname==='/api/admin/reader/library'){reads++;return {items:['a','b','c'].map(id=>({id,title:'Export '+id,source:'Source',category:null,topicSlugs:[],classificationVersion:0,state:{articleId:id,starred:false,status:'to-read',version:0,updatedAt:null},note:null,matches:[]})),nextCursor:null,filters:{sources:[],categories:[{id:'uncategorized',name:'待分类'}],topics:[{slug:'skills',name:'Skills',definition:'Skills'}]}};}
      if(url.pathname==='/api/admin/reader/notes/export.zip'){assert.equal(req.method,'POST');assert.equal(req.headers['x-csrf-token'],'test-csrf');let text='';for await(const chunk of req)text+=chunk;requests.push(JSON.parse(text));if(release===undefined)await new Promise<void>(resolve=>{release=resolve;});if(fail){expired=fail===401;res.statusCode=fail;return {detail:'Batch download unavailable'};}res.setHeader('content-type','application/zip');return res.end(Buffer.from('private zip bytes'));}
      if(req.method!=='GET')writes.push(req.method!);
    }));
    const context=await browser.newContext({viewport:{width:320,height:800},acceptDownloads:true});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader');
    await page.getByRole('checkbox',{name:'全选本页',exact:true}).check();await page.getByRole('checkbox',{name:'选择 Export c',exact:true}).uncheck();await page.getByRole('button',{name:'批量整理',exact:true}).click();let organizer=page.getByRole('dialog');await organizer.getByRole('button',{name:'添加Skills',exact:true}).click();await organizer.getByRole('radio',{name:'收藏与阅读状态',exact:true}).check();await organizer.getByRole('combobox',{name:'批量阅读状态',exact:true}).selectOption('read');await organizer.getByRole('button',{name:'关闭',exact:true}).click();await expect(organizer).toHaveCount(0);
    const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出所选文章笔记 Markdown（ZIP）',exact:true}).click();await expect(page.getByRole('button',{name:'导出中…',exact:true})).toBeDisabled();await expect.poll(()=>requests.length).toBe(1);release!();const file=await download;assert.equal(file.suggestedFilename(),'reading-notes.zip');const stream=await file.createReadStream();assert(stream);let bytes='';for await(const part of stream)bytes+=part;assert.equal(bytes,'private zip bytes');
    await expect(page.getByRole('checkbox',{name:'选择 Export a',exact:true})).toBeChecked();await page.getByRole('button',{name:'批量整理',exact:true}).click();organizer=page.getByRole('dialog');await expect(organizer.getByRole('combobox',{name:'批量阅读状态',exact:true})).toHaveValue('read');await organizer.getByRole('radio',{name:'分类与主题',exact:true}).check();await expect(organizer.getByRole('button',{name:'添加Skills',exact:true})).toHaveAttribute('aria-pressed','true');await organizer.getByRole('button',{name:'关闭',exact:true}).click();assert.equal(reads,1);assert.deepEqual(requests,[{articleIds:['a','b']}]);assert.deepEqual(writes,[]);
    fail=503;await page.getByRole('button',{name:'导出所选文章笔记 Markdown（ZIP）',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Batch download unavailable');await page.getByRole('button',{name:'批量整理',exact:true}).click();organizer=page.getByRole('dialog');await expect(organizer.getByRole('button',{name:'添加Skills',exact:true})).toHaveAttribute('aria-pressed','true');await organizer.getByRole('button',{name:'关闭',exact:true}).click();await expect(page.getByRole('checkbox',{name:'选择 Export a',exact:true})).toBeChecked();
    fail=401;await page.getByRole('button',{name:'导出所选文章笔记 Markdown（ZIP）',exact:true}).click();await expect(page).toHaveURL(/\/admin\/login/);assert.deepEqual(writes,[]);
  }finally{release?.();await browser.close();await web?.stop();}
});

test('a pending batch download is discarded after selection, navigation, refresh or session expiry',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,expired=false,release:(()=>void)|undefined,started=0,downloads=0;
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;if(expired||!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/views')return {items:[]};
      if(url.pathname==='/api/admin/reader/library')return {items:[{id:'pending',title:'Pending export',source:'Source',category:null,topicSlugs:[],classificationVersion:0,state:{articleId:'pending',starred:false,status:'to-read',version:0,updatedAt:null},note:null,matches:[]}],nextCursor:url.searchParams.has('cursor')?null:'next-batch',filters:{sources:[],categories:[],topics:[]}};
      if(url.pathname==='/api/admin/reader/notes/export.zip'){started++;await new Promise<void>(resolve=>{release=resolve;});res.setHeader('content-type','application/zip');return res.end(Buffer.from('late private file'));}
    }));
    const context=await browser.newContext({acceptDownloads:true});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();page.on('download',()=>downloads++);await visit(page,web.origin+'/admin/reader');
    for(const action of ['selection','navigation','refresh','expiry']){
      const pick=page.getByRole('checkbox',{name:'选择 Pending export',exact:true});await pick.check();await page.getByRole('button',{name:'导出所选文章笔记 Markdown（ZIP）',exact:true}).click();await expect.poll(()=>started).toBe(['selection','navigation','refresh','expiry'].indexOf(action)+1);
      if(action==='selection')await pick.uncheck();
      if(action==='navigation'){await page.getByRole('link',{name:'更早的文章',exact:true}).click();await expect(page).toHaveURL(/cursor=next-batch/);}
      if(action==='refresh'){await page.evaluate(()=>{const router=(globalThis as any).__reactRouterDataRouter;void router.revalidate();});await expect(pick).not.toBeChecked();}
      if(action==='expiry'){expired=true;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page).toHaveURL(/\/admin\/login/);}
      release!();await page.waitForTimeout(300);assert.equal(downloads,0,action+' invalidates the private file');
    }
  }finally{release?.();await browser.close();await web?.stop();}
});

test('native logout submission invalidates a batch download before the logout redirect returns',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,releaseZip:(()=>void)|undefined,releaseLogout:(()=>void)|undefined,started=0,logoutStarted=0,downloads=0;
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/auth/logout'){logoutStarted++;await new Promise<void>(resolve=>releaseLogout=resolve);res.statusCode=303;res.setHeader('location','/admin/login');return res.end();}
      if(!url.pathname.startsWith('/api/admin/'))return;if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};if(url.pathname==='/api/admin/reader/views')return {items:[]};
      if(url.pathname==='/api/admin/reader/library')return {items:[{id:'logout-batch',title:'Logout export',source:'Source',category:null,topicSlugs:[],classificationVersion:0,state:{articleId:'logout-batch',starred:false,status:'to-read',version:0,updatedAt:null},note:null,matches:[]}],nextCursor:null,filters:{sources:[],categories:[],topics:[]}};
      if(url.pathname==='/api/admin/reader/notes/export.zip'){started++;await new Promise<void>(resolve=>releaseZip=resolve);res.setHeader('content-type','application/zip');return res.end(Buffer.from('late private file'));}
    }));
    const context=await browser.newContext({acceptDownloads:true});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();page.on('download',()=>downloads++);await visit(page,web.origin+'/admin/reader');await page.getByRole('checkbox',{name:'全选本页',exact:true}).check();await page.getByRole('button',{name:'导出所选文章笔记 Markdown（ZIP）',exact:true}).click();await expect.poll(()=>started).toBe(1);
    await page.evaluate(()=>document.querySelector<HTMLFormElement>('form[action="/api/auth/logout"]')!.requestSubmit());await expect.poll(()=>logoutStarted).toBe(1);releaseZip!();await page.waitForTimeout(500);assert.equal(downloads,0,'logout began even though the original document remains mounted');releaseLogout!();
  }finally{releaseZip?.();releaseLogout?.();await browser.close();await web?.stop();}
});

test('private article topic choices save, survive reload and remain editable after a conflict without clearing notes',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  let article={id:'topics-ui',title:'Topic editing',classificationVersion:0,category:null as string|null,topicSlugs:['mcp']};
  let conflict=false;const writes:Array<{expectedVersion:number;category:string|null;topicSlugs:string[]}> = [];
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/categories')return {items:[{id:'uncategorized',name:'待分类'},{id:'agents',name:'智能体工程'}]};
      if(url.pathname==='/api/site/topics')return {topics:[{slug:'mcp',name:'MCP 与工具调用',definition:'Tools'},{slug:'skills',name:'Skills 与扩展',definition:'Skills'}]};
      if(url.pathname.startsWith('/api/admin/')){
        if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
        if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
        if(url.pathname.endsWith('/classification')&&req.method==='PATCH'){
          let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);writes.push(body);
          assert.equal(req.headers['x-csrf-token'],'test-csrf');
          if(conflict||body.expectedVersion!==article.classificationVersion){res.statusCode=409;return {detail:'分类冲突'};}
          article={...article,category:body.category==='uncategorized'?null:body.category,topicSlugs:body.topicSlugs,classificationVersion:article.classificationVersion+1};return article;
        }
        if(url.pathname==='/api/admin/reader/articles/topics-ui')return {article,state:{articleId:article.id,starred:false,status:'to-read',version:0},note:{articleId:article.id,text:'Saved note',version:1},currentSnapshot:null};
      }
    }));
    const context=await browser.newContext({viewport:{width:390,height:844}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();
    await visit(page,web.origin+'/admin/reader/articles/topics-ui');
    await expect(page.getByRole('checkbox',{name:'MCP 与工具调用',exact:true})).toBeChecked();
    await page.getByRole('checkbox',{name:'MCP 与工具调用',exact:true}).uncheck();await page.getByRole('checkbox',{name:'Skills 与扩展',exact:true}).check();
    await page.getByRole('combobox',{name:'文章分类',exact:true}).selectOption('agents');
    await page.getByRole('button',{name:'保存分类与主题',exact:true}).click();await expect(page.getByText('分类与主题已保存',{exact:true})).toBeVisible();
    assert.deepEqual(writes[0],{expectedVersion:0,category:'agents',topicSlugs:['skills']});
    await visit(page,page.url());await expect(page.getByRole('checkbox',{name:'Skills 与扩展',exact:true})).toBeChecked();
    await page.getByRole('button',{name:'编辑笔记',exact:true}).click();
    await page.getByRole('textbox',{name:'文章笔记',exact:true}).fill('Keep note draft');
    await page.getByRole('checkbox',{name:'MCP 与工具调用',exact:true}).check();conflict=true;article={...article,classificationVersion:2,topicSlugs:['mcp']};
    await page.getByRole('button',{name:'保存分类与主题',exact:true}).click();await expect(page.getByRole('alert')).toContainText('冲突');
    await expect(page.getByRole('checkbox',{name:'Skills 与扩展',exact:true})).toBeChecked();await expect(page.getByRole('checkbox',{name:'MCP 与工具调用',exact:true})).toBeChecked();
    await page.getByRole('button',{name:'重新载入分类与主题',exact:true}).click();
    await expect(page.getByRole('checkbox',{name:'Skills 与扩展',exact:true})).not.toBeChecked();await expect(page.getByRole('textbox',{name:'文章笔记',exact:true})).toHaveValue('Keep note draft');
    conflict=false;await page.getByRole('checkbox',{name:'MCP 与工具调用',exact:true}).uncheck();await page.getByRole('button',{name:'保存分类与主题',exact:true}).click();
    await expect(page.getByText('分类与主题已保存',{exact:true})).toBeVisible();assert.deepEqual(writes.at(-1)!.topicSlugs,[]);assert.equal(writes.at(-1)!.expectedVersion,2);
    await context.clearCookies();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page).toHaveURL(/\/admin\/login/);await expect(page.getByRole('checkbox')).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

test('private library confirms only selected articles, submits topic deltas once and revalidates the original filters',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  const writes:unknown[]=[],queries:string[]=[];let applied=false,release:(()=>void)|undefined;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;
      if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/views'&&req.method==='GET')return {items:[]};
      if(url.pathname==='/api/admin/reader/library'){
        queries.push(url.search);
        return {items:(applied?[['c','Retained article',7]]:[['a','Article A',2],['b','Article B',0],['c','Retained article',7]]).map(([id,title,classificationVersion])=>({id,title,classificationVersion,source:'Source',category:null,topicSlugs:[],withdrawn:false,state:{articleId:id,starred:true,status:'reading',version:1,updatedAt:null},matches:[]})),nextCursor:null,filters:{sources:[{id:'source',name:'Source'}],categories:[{id:'uncategorized',name:'待分类'},{id:'agents',name:'智能体工程'}],topics:[{slug:'mcp',name:'MCP 与工具调用',definition:'Tools'},{slug:'skills',name:'Skills 与扩展',definition:'Skills'},{slug:'cost',name:'性能与成本',definition:'Cost'}]}};
      }
      if(url.pathname==='/api/admin/reader/classification'&&req.method==='PATCH'){
        assert.equal(req.headers['x-csrf-token'],'test-csrf');let body='';for await(const chunk of req)body+=chunk;writes.push(JSON.parse(body));await gate;applied=true;return {selected:2,changed:2};
      }
    }));
    const context=await browser.newContext({viewport:{width:390,height:844}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();
    const query='q=memory&sourceId=source&category=agents&topic=mcp&starred=true&status=reading';
    await visit(page,web.origin+'/admin/reader?'+query);
    await page.getByRole('checkbox',{name:'全选本页',exact:true}).check();await expect(page.getByText('已选3篇',{exact:true})).toBeVisible();
    await page.getByRole('checkbox',{name:'选择 Retained article',exact:true}).uncheck();
    await page.getByRole('button',{name:'批量整理',exact:true}).click();const organizer=page.getByRole('dialog');
    await organizer.getByRole('combobox',{name:'批量分类',exact:true}).selectOption('uncategorized');
    await organizer.getByRole('button',{name:'移除MCP 与工具调用',exact:true}).click();
    await organizer.getByRole('searchbox',{name:'搜索主题'}).fill('Skills');
    await expect(organizer.getByRole('button',{name:'移除MCP 与工具调用',exact:true})).toHaveCount(0);
    await organizer.getByRole('button',{name:'添加Skills 与扩展',exact:true}).click();
    await organizer.getByRole('button',{name:'检查批量变更',exact:true}).press('Enter');
    await expect(organizer.getByRole('heading',{name:'确认整理2篇文章'})).toBeFocused();
    await page.keyboard.press('Enter');
    const review=organizer.getByRole('region',{name:'确认批量整理',exact:true});await expect(review).toContainText('Article A');await expect(review).toContainText('Article B');await expect(review).not.toContainText('Retained article');
    await expect(review).toContainText('待分类');await expect(review).toContainText('Skills 与扩展');await expect(review).toContainText('MCP 与工具调用');assert.equal(writes.length,0);
    await organizer.getByRole('button',{name:'返回调整',exact:true}).click();await expect(organizer.getByRole('button',{name:'添加Skills 与扩展',exact:true})).toHaveAttribute('aria-pressed','true');
    await organizer.getByRole('button',{name:'检查批量变更',exact:true}).click();await organizer.getByRole('button',{name:'确认整理2篇',exact:true}).click();
    await expect(organizer.getByRole('button',{name:'整理中…',exact:true})).toBeDisabled();await expect.poll(()=>writes.length).toBe(1);
    release!();await expect(page.getByRole('status').filter({hasText:'已整理 2 篇文章'})).toBeVisible();await expect(organizer).toHaveCount(0);await expect(page.getByRole('checkbox',{name:'选择 Article A',exact:true})).toHaveCount(0);
    await expect(page.getByRole('checkbox',{name:'选择 Retained article',exact:true})).not.toBeChecked();
    assert.deepEqual(writes,[{articles:[{id:'a',expectedVersion:2},{id:'b',expectedVersion:0}],category:null,addTopicSlugs:['skills'],removeTopicSlugs:['mcp']}]);
    assert.equal(page.url(),web.origin+'/admin/reader?'+query);assert(queries.length>=2);assert.equal(queries.at(-1),'?'+query);
  }finally{release?.();await browser.close();await web?.stop();}
});

test('private bulk selection survives conflicts and clears on reload, filtering, paging and session expiry',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;let version=1;
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;
      if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/views'&&req.method==='GET')return {items:[]};
      if(url.pathname==='/api/admin/reader/library')return {items:[{id:'same-id',title:'Selectable article',classificationVersion:version,source:'Source',category:null,topicSlugs:[],withdrawn:false,state:{articleId:'same-id',starred:false,status:'to-read',version:0,updatedAt:null},matches:[]}],nextCursor:url.searchParams.has('cursor')?null:'next-page',filters:{sources:[],categories:[{id:'uncategorized',name:'待分类'}],topics:[{slug:'skills',name:'Skills 与扩展',definition:'Skills'}]}};
      if(url.pathname==='/api/admin/reader/classification'&&req.method==='PATCH'){version++;res.statusCode=409;return {detail:'分类已改变'};}
    }));
    const context=await browser.newContext({viewport:{width:320,height:700}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader');
    const pick=page.getByRole('checkbox',{name:'选择 Selectable article',exact:true});await expect(page.getByRole('button',{name:'批量整理',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'导出所选文章笔记 Markdown（ZIP）',exact:true})).toHaveCount(0);
    await pick.check();await page.getByRole('button',{name:'批量整理',exact:true}).click();const organizer=page.getByRole('dialog'),action=organizer.getByRole('button',{name:'添加Skills 与扩展',exact:true});
    await action.click();await organizer.getByRole('button',{name:'检查批量变更',exact:true}).click();await organizer.getByRole('button',{name:'确认整理1篇',exact:true}).click();
    await expect(organizer.getByRole('alert')).toContainText('整批未保存');await expect(organizer).toBeVisible();
    await organizer.getByRole('button',{name:'返回调整',exact:true}).click();await expect(action).toHaveAttribute('aria-pressed','true');
    await organizer.getByRole('button',{name:'关闭',exact:true}).click();await expect(organizer).toHaveCount(0);await expect(pick).toBeChecked();await page.getByRole('button',{name:'批量整理',exact:true}).click();const reopened=page.getByRole('dialog');await expect(reopened.getByRole('button',{name:'添加Skills 与扩展',exact:true})).toHaveAttribute('aria-pressed','true');
    await reopened.getByRole('button',{name:'重新载入列表并清除选择',exact:true}).click();await expect(reopened).toHaveCount(0);await expect(pick).not.toBeChecked();
    await pick.check();await page.getByRole('link',{name:'更早的文章',exact:true}).click();await expect(page).toHaveURL(/cursor=next-page/);await expect(pick).not.toBeChecked();
    await pick.check();await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('changed');await page.getByRole('searchbox',{name:'关键词',exact:true}).press('Enter');await expect(page).toHaveURL(/q=changed/);await expect(pick).not.toBeChecked();
    await pick.check();await context.clearCookies();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page).toHaveURL(/\/admin\/login/);await expect(pick).toHaveCount(0);await expect(page.getByRole('combobox',{name:'批量分类',exact:true})).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

test('private library previews selected favorites and reading state, submits state versions once and revalidates filters',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;const writes:unknown[]=[],queries:string[]=[];let applied=false,release:(()=>void)|undefined;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;
      if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/views'&&req.method==='GET')return {items:[]};
      if(url.pathname==='/api/admin/reader/library'){
        queries.push(url.search);return {items:(applied?[['c','Remaining article',9,5]]:[['a','State article A',7,2],['b','State article B',8,0],['c','Remaining article',9,5]]).map(([id,title,classificationVersion,version])=>({id,title,classificationVersion,source:'Source',category:'agents',topicSlugs:['mcp'],withdrawn:false,state:{articleId:id,starred:true,status:'reading',version,updatedAt:null},matches:[]})),nextCursor:null,filters:{sources:[{id:'source',name:'Source'}],categories:[{id:'agents',name:'智能体工程'}],topics:[{slug:'mcp',name:'MCP 与工具调用',definition:'Tools'}]}};
      }
      if(url.pathname==='/api/admin/reader/state'&&req.method==='PATCH'){
        assert.equal(req.headers['x-csrf-token'],'test-csrf');let body='';for await(const chunk of req)body+=chunk;writes.push(JSON.parse(body));await gate;applied=true;return {selected:2,changed:2};
      }
    }));
    const context=await browser.newContext({viewport:{width:390,height:844}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();
    const query='q=memory&sourceId=source&category=agents&topic=mcp&starred=true&status=reading';await visit(page,web.origin+'/admin/reader?'+query);
    await page.getByRole('checkbox',{name:'全选本页',exact:true}).check();await page.getByRole('checkbox',{name:'选择 Remaining article',exact:true}).uncheck();await page.getByRole('button',{name:'批量整理',exact:true}).click();const organizer=page.getByRole('dialog');
    await organizer.getByRole('radio',{name:'收藏与阅读状态',exact:true}).check();await organizer.getByRole('combobox',{name:'批量收藏',exact:true}).selectOption('false');await organizer.getByRole('combobox',{name:'批量阅读状态',exact:true}).selectOption('read');
    await organizer.getByRole('button',{name:'检查批量变更',exact:true}).click();const review=organizer.getByRole('region',{name:'确认批量整理',exact:true});
    await expect(review).toContainText('取消收藏');await expect(review).toContainText('已读');await expect(review).toContainText('State article A');await expect(review).toContainText('State article B');await expect(review).not.toContainText('Remaining article');assert.equal(writes.length,0);
    await organizer.getByRole('button',{name:'返回调整',exact:true}).click();await expect(organizer.getByRole('combobox',{name:'批量收藏',exact:true})).toHaveValue('false');await expect(organizer.getByRole('combobox',{name:'批量阅读状态',exact:true})).toHaveValue('read');
    await organizer.getByRole('button',{name:'检查批量变更',exact:true}).click();await organizer.getByRole('button',{name:'确认整理2篇',exact:true}).click();await expect(organizer.getByRole('button',{name:'整理中…',exact:true})).toBeDisabled();await expect.poll(()=>writes.length).toBe(1);
    release!();await expect(page.getByRole('status').filter({hasText:'已整理 2 篇文章'})).toBeVisible();await expect(organizer).toHaveCount(0);await expect(page.getByRole('checkbox',{name:'选择 State article A',exact:true})).toHaveCount(0);await expect(page.getByRole('checkbox',{name:'选择 Remaining article',exact:true})).not.toBeChecked();
    assert.deepEqual(writes,[{articles:[{id:'a',expectedVersion:2},{id:'b',expectedVersion:0}],starred:false,status:'read'}]);assert.equal(page.url(),web.origin+'/admin/reader?'+query);assert(queries.length>=2);assert.equal(queries.at(-1),'?'+query);
  }finally{release?.();await browser.close();await web?.stop();}
});

test('private bulk state sends only the requested field and ignores inactive classification controls',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;const writes:unknown[]=[];let version=3;
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;
      if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/views'&&req.method==='GET')return {items:[]};
      if(url.pathname==='/api/admin/reader/library')return {items:[{id:'single-state',title:'Single state',classificationVersion:19,source:'Source',category:null,topicSlugs:[],withdrawn:false,state:{articleId:'single-state',starred:false,status:'reading',version,updatedAt:null},matches:[]}],nextCursor:null,filters:{sources:[],categories:[{id:'uncategorized',name:'待分类'}],topics:[{slug:'skills',name:'Skills 与扩展',definition:'Skills'}]}};
      if(url.pathname==='/api/admin/reader/state'&&req.method==='PATCH'){let body='';for await(const chunk of req)body+=chunk;writes.push(JSON.parse(body));version++;return {selected:1,changed:1};}
    }));
    const context=await browser.newContext();await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader');
    const cases=[{field:'批量收藏',value:'true',version:3,patch:{starred:true}},{field:'批量收藏',value:'false',version:4,patch:{starred:false}},{field:'批量阅读状态',value:'to-read',version:5,patch:{status:'to-read'}},{field:'批量阅读状态',value:'reading',version:6,patch:{status:'reading'}},{field:'批量阅读状态',value:'read',version:7,patch:{status:'read'}}];
    for(const item of cases){
      await page.getByRole('checkbox',{name:'选择 Single state',exact:true}).check();await page.getByRole('button',{name:'批量整理',exact:true}).click();const organizer=page.getByRole('dialog');await organizer.getByRole('button',{name:'添加Skills 与扩展',exact:true}).click();await organizer.getByRole('radio',{name:'收藏与阅读状态',exact:true}).check();
      await organizer.getByRole('button',{name:'检查批量变更',exact:true}).click();await expect(organizer.getByRole('alert')).toBeVisible();assert.equal(writes.length,item.version-3);
      await organizer.getByRole('combobox',{name:item.field,exact:true}).selectOption(item.value);await organizer.getByRole('button',{name:'检查批量变更',exact:true}).click();await expect(organizer.getByRole('region',{name:'确认批量整理',exact:true})).toContainText('保留');
      await organizer.getByRole('button',{name:'确认整理1篇',exact:true}).click();await expect(organizer).toHaveCount(0);await expect(page.getByRole('checkbox',{name:'选择 Single state',exact:true})).not.toBeChecked();
      assert.deepEqual(writes.at(-1),{articles:[{id:'single-state',expectedVersion:item.version}],...item.patch});
    }
  }finally{await browser.close();await web?.stop();}
});

test('private bulk state preserves conflicting choices and clears them on reload, navigation and session expiry',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,expired=false,expireWrite=false;let version=2;const writes:unknown[]=[];
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;
      if(expired||!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/views'&&req.method==='GET')return {items:[]};
      if(url.pathname==='/api/admin/reader/library')return {items:[{id:'conflict-state',title:'Conflict state',classificationVersion:18,source:'Source',category:null,topicSlugs:[],withdrawn:false,state:{articleId:'conflict-state',starred:true,status:'read',version,updatedAt:null},matches:[]}],nextCursor:url.searchParams.has('cursor')?null:'next-state',filters:{sources:[],categories:[{id:'uncategorized',name:'待分类'}],topics:[]}};
      if(url.pathname==='/api/admin/reader/state'&&req.method==='PATCH'){let body='';for await(const chunk of req)body+=chunk;writes.push(JSON.parse(body));version++;res.statusCode=expireWrite?401:409;expired=expireWrite;return {detail:'状态已改变'};}
    }));
    const context=await browser.newContext({viewport:{width:320,height:700}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader');
    const pick=page.getByRole('checkbox',{name:'选择 Conflict state',exact:true});
    await pick.check();await page.getByRole('button',{name:'批量整理',exact:true}).click();const organizer=page.getByRole('dialog'),mode=organizer.getByRole('radio',{name:'收藏与阅读状态',exact:true});await mode.check();await organizer.getByRole('combobox',{name:'批量收藏',exact:true}).selectOption('false');await organizer.getByRole('combobox',{name:'批量阅读状态',exact:true}).selectOption('reading');await organizer.getByRole('button',{name:'检查批量变更',exact:true}).click();await organizer.getByRole('button',{name:'确认整理1篇',exact:true}).click();
    await expect(organizer.getByRole('alert')).toContainText('整批未保存');await expect(organizer).toBeVisible();await organizer.getByRole('button',{name:'返回调整',exact:true}).click();await expect(mode).toBeChecked();await expect(organizer.getByRole('combobox',{name:'批量收藏',exact:true})).toHaveValue('false');await expect(organizer.getByRole('combobox',{name:'批量阅读状态',exact:true})).toHaveValue('reading');
    await organizer.getByRole('button',{name:'关闭',exact:true}).click();await expect(organizer).toHaveCount(0);await expect(pick).toBeChecked();await page.getByRole('button',{name:'批量整理',exact:true}).click();const reopened=page.getByRole('dialog');await expect(reopened.getByRole('combobox',{name:'批量收藏',exact:true})).toHaveValue('false');await expect(reopened.getByRole('combobox',{name:'批量阅读状态',exact:true})).toHaveValue('reading');
    assert.deepEqual(writes,[{articles:[{id:'conflict-state',expectedVersion:2}],starred:false,status:'reading'}]);
    await reopened.getByRole('button',{name:'重新载入列表并清除选择',exact:true}).click();await expect(reopened).toHaveCount(0);await expect(pick).not.toBeChecked();
    await pick.check();await page.getByRole('link',{name:'更早的文章',exact:true}).click();await expect(page).toHaveURL(/cursor=next-state/);await expect(pick).not.toBeChecked();
    await pick.check();await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('changed');await page.getByRole('searchbox',{name:'关键词',exact:true}).press('Enter');await expect(page).toHaveURL(/q=changed/);await expect(pick).not.toBeChecked();
    await pick.check();await page.getByRole('button',{name:'批量整理',exact:true}).click();const last=page.getByRole('dialog');await last.getByRole('radio',{name:'收藏与阅读状态',exact:true}).check();await last.getByRole('combobox',{name:'批量阅读状态',exact:true}).selectOption('read');await last.getByRole('button',{name:'检查批量变更',exact:true}).click();expireWrite=true;await last.getByRole('button',{name:'确认整理1篇',exact:true}).click();
    await expect(page).toHaveURL(/\/admin\/login/);await expect(pick).toHaveCount(0);await expect(page.getByRole('combobox',{name:'批量阅读状态',exact:true})).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

test('saved views persist applied filters, open from page one and confirm rename, replacement and deletion',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,release:(()=>void)|undefined;const gate=new Promise<void>(resolve=>{release=resolve;});
  let views:SavedReaderView[]=[];const writes:Array<{method:string;body:unknown}>=[],queries:string[]=[];
  const filters={q:'memory',sourceId:'source',category:'agents',topic:'mcp',starred:'false' as const,status:'to-read' as const};
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/library'){queries.push(url.search);return {items:[{id:'view-article',title:'View article',source:'Source',category:'agents',topicSlugs:['mcp'],withdrawn:false,classificationVersion:3,state:{articleId:'view-article',starred:false,status:'to-read',version:2,updatedAt:null},matches:[]}],nextCursor:null,filters:{sources:[{id:'source',name:'Source'}],categories:[{id:'agents',name:'智能体工程'}],topics:[{slug:'mcp',name:'MCP 与工具调用',definition:'Tools'}]}};}
      if(url.pathname==='/api/admin/reader/views'&&req.method==='GET')return {items:views};
      if(url.pathname.startsWith('/api/admin/reader/views')&&req.method!=='GET'){
        assert.equal(req.headers['x-csrf-token'],'test-csrf');let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);writes.push({method:req.method!,body});
        if(req.method==='POST'){await gate;const value={id:'saved-view',name:body.name,filters:body.filters,version:1,createdAt:'2026-10-29T00:00:00.000Z',updatedAt:'2026-10-29T00:00:00.000Z'};views=[value];return value;}
        assert.equal(body.expectedVersion,views[0]!.version);if(req.method==='DELETE'){views=[];return {deleted:true};}
        const value={...views[0]!,...(body.name?{name:body.name}:{}),...(body.filters?{filters:body.filters}:{}),version:views[0]!.version+1};views=[value];return value;
      }
      if(url.pathname==='/api/admin/reader/views/saved-view')return views[0];
    }));
    const context=await browser.newContext({viewport:{width:390,height:900}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader?'+new URLSearchParams({...filters,cursor:'old-page',limit:'7'}));
    const viewsSummary=page.locator('summary').filter({hasText:/^常用视图$/}),section=page.getByRole('region',{name:'常用视图',exact:true});await expect(section).toBeHidden();await viewsSummary.click();await expect(section).toBeVisible();const add=section.getByRole('form',{name:'保存常用视图',exact:true});
    await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('unapplied draft');await add.getByRole('textbox',{name:'视图名称',exact:true}).fill('Memory view');await add.getByRole('button',{name:'保存当前条件为视图',exact:true}).click();await expect(add.getByRole('button',{name:'保存中…',exact:true})).toBeDisabled();await expect.poll(()=>writes.length).toBe(1);release!();
    let row=section.getByRole('region',{name:'视图：Memory view',exact:true});await expect(row).toBeVisible();assert.deepEqual(writes,[{method:'POST',body:{name:'Memory view',filters}}]);
    await page.getByRole('checkbox',{name:'选择 View article',exact:true}).check();await row.getByRole('link',{name:'打开视图：Memory view',exact:true}).click();await expect(page).not.toHaveURL(/cursor=|limit=/);assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),filters);await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('memory');await expect(page.getByRole('checkbox',{name:'选择 View article',exact:true})).not.toBeChecked();
    await page.getByRole('combobox',{name:'类别',exact:true}).selectOption('');await expect.poll(()=>new URL(page.url()).searchParams.has('category')).toBe(false);await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('draft before back');await page.goBack();await expect.poll(()=>new URL(page.url()).searchParams.get('category')).toBe('agents');await expect(page.getByRole('searchbox',{name:'关键词',exact:true})).toHaveValue('memory');await expect(page.getByRole('checkbox',{name:'选择 View article',exact:true})).not.toBeChecked();
    await add.getByRole('textbox',{name:'视图名称',exact:true}).fill('Other unsaved draft');await row.getByText('管理视图',{exact:true}).click();await row.getByRole('textbox',{name:'视图名称',exact:true}).fill('Renamed view');await row.getByRole('button',{name:'保存名称',exact:true}).click();row=section.getByRole('region',{name:'视图：Renamed view',exact:true});await expect(row).toBeVisible();await expect(add.getByRole('textbox',{name:'视图名称',exact:true})).toHaveValue('Other unsaved draft');
    await page.getByRole('searchbox',{name:'关键词',exact:true}).fill('updated');await page.getByRole('searchbox',{name:'关键词',exact:true}).press('Enter');await expect(page).toHaveURL(/q=updated/);
    await row.getByRole('button',{name:'用当前条件更新',exact:true}).click();const update=row.getByRole('region',{name:'确认更新视图条件',exact:true});await expect(update).toContainText('memory');await expect(update).toContainText('updated');assert.equal(writes.length,2);await update.getByRole('button',{name:'取消更新',exact:true}).click();assert.equal(writes.length,2);
    await row.getByRole('button',{name:'用当前条件更新',exact:true}).click();await update.getByRole('button',{name:'确认更新条件',exact:true}).click();await expect(page.getByRole('status',{name:'操作提示'})).toContainText('筛选条件已更新');
    await row.getByRole('button',{name:'删除视图',exact:true}).click();const remove=row.getByRole('region',{name:'确认删除视图',exact:true});await expect(remove).toContainText('保留');assert.equal(writes.length,3);await remove.getByRole('button',{name:'取消删除',exact:true}).click();assert.equal(writes.length,3);
    await row.getByRole('button',{name:'删除视图',exact:true}).click();await remove.getByRole('button',{name:'确认删除',exact:true}).click();await expect(row).toHaveCount(0);await expect(page.getByRole('link',{name:'View article',exact:true})).toBeVisible();await expect(add.getByRole('textbox',{name:'视图名称',exact:true})).toHaveValue('Other unsaved draft');
    assert.deepEqual(writes,[{method:'POST',body:{name:'Memory view',filters}},{method:'PATCH',body:{expectedVersion:1,name:'Renamed view'}},{method:'PATCH',body:{expectedVersion:2,filters:{...filters,q:'updated'}}},{method:'DELETE',body:{expectedVersion:3}}]);assert(queries.some(query=>!query.includes('cursor=')&&query.includes('q=memory')));
  }finally{release?.();await browser.close();await web?.stop();}
});

test('saved views isolate list failures and retain conflicting and unrelated drafts until explicit reload or expiry',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,failList=true,expired=false;let current:SavedReaderView={id:'conflict-view',name:'Initial view',filters:{q:'private-query-marker'},version:1,createdAt:'2026-10-29T00:00:00.000Z',updatedAt:'2026-10-29T00:00:00.000Z'};
  const writes:unknown[]=[];
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;if(expired||!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/library')return {items:[{id:'available',title:'Article stays available',source:'Source',category:null,topicSlugs:[],withdrawn:false,classificationVersion:0,state:{articleId:'available',starred:false,status:'to-read',version:0,updatedAt:null},matches:[]}],nextCursor:null,filters:{sources:[],categories:[],topics:[]}};
      if(url.pathname==='/api/admin/reader/views'&&req.method==='GET'){if(failList){res.statusCode=503;return {detail:'Unavailable'};}return {items:[current]};}
      if(url.pathname==='/api/admin/reader/views/conflict-view'&&req.method==='GET')return current;
      if(url.pathname.startsWith('/api/admin/reader/views')&&req.method!=='GET'){let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);writes.push(body);if(req.method==='POST'){res.statusCode=409;return {detail:'名称已存在'};}if(body.expectedVersion!==current.version){res.statusCode=409;return {detail:'视图已改变'};}expired=true;res.statusCode=401;return {};}
    }));
    const context=await browser.newContext();await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader');await page.locator('summary').filter({hasText:/^常用视图$/}).click();const section=page.getByRole('region',{name:'常用视图',exact:true});await expect(section).toBeVisible();await expect(section.getByRole('alert')).toContainText('视图列表');await expect(page.getByRole('link',{name:'Article stays available',exact:true})).toBeVisible();
    const add=section.getByRole('form',{name:'保存常用视图',exact:true});await add.getByRole('textbox',{name:'视图名称',exact:true}).fill('Retained new draft');await add.getByRole('button',{name:'保存当前条件为视图',exact:true}).click();await expect(add.getByRole('alert')).toContainText('名称已存在');await expect(add.getByRole('textbox',{name:'视图名称',exact:true})).toHaveValue('Retained new draft');
    failList=false;await section.getByRole('button',{name:'刷新视图列表',exact:true}).click();let row=section.getByRole('region',{name:'视图：Initial view',exact:true});await row.getByText('管理视图',{exact:true}).click();await row.getByRole('textbox',{name:'视图名称',exact:true}).fill('Conflicting rename');
    failList=true;await section.getByRole('button',{name:'刷新视图列表',exact:true}).click();await expect(row.getByRole('textbox',{name:'视图名称',exact:true})).toHaveValue('Conflicting rename');await expect(add.getByRole('textbox',{name:'视图名称',exact:true})).toHaveValue('Retained new draft');
    current={...current,name:'Remote name',version:2};failList=false;await section.getByRole('button',{name:'刷新视图列表',exact:true}).click();row=section.getByRole('region',{name:'视图：Remote name',exact:true});await row.getByRole('button',{name:'保存名称',exact:true}).click();await expect(row.getByRole('alert')).toContainText('视图已改变');await expect(row.getByRole('textbox',{name:'视图名称',exact:true})).toHaveValue('Conflicting rename');assert.deepEqual(writes[1],{expectedVersion:1,name:'Conflicting rename'});
    await row.getByRole('button',{name:'载入已保存版本',exact:true}).click();await expect(row.getByRole('textbox',{name:'视图名称',exact:true})).toHaveValue('Remote name');await expect(add.getByRole('textbox',{name:'视图名称',exact:true})).toHaveValue('Retained new draft');
    await row.getByRole('textbox',{name:'视图名称',exact:true}).fill('Expire rename');await row.getByRole('button',{name:'保存名称',exact:true}).click();await expect(page).toHaveURL(/\/admin\/login/);await expect(section).toHaveCount(0);await expect(page.getByText('private-query-marker')).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

test('saved views explain missing references and require explicit condition replacement before opening',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;let view:SavedReaderView={id:'missing-source',name:'Old source view',filters:{sourceId:'removed-source'},version:1,createdAt:'2026-10-29T00:00:00.000Z',updatedAt:'2026-10-29T00:00:00.000Z'};
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/library')return {items:[],nextCursor:null,filters:{sources:[],categories:[],topics:[]}};
      if(url.pathname==='/api/admin/reader/views')return {items:[view]};
      if(url.pathname==='/api/admin/reader/views/missing-source'&&req.method==='PATCH'){let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);assert.deepEqual(body,{expectedVersion:1,filters:{}});view={...view,filters:{},version:2};return view;}
    }));
    const context=await browser.newContext({viewport:{width:320,height:800}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader?cursor=old-page&limit=7');await page.locator('summary').filter({hasText:/^常用视图$/}).click();const section=page.getByRole('region',{name:'常用视图',exact:true});await expect(section).toBeVisible();const row=section.getByRole('region',{name:'视图：Old source view',exact:true});await expect(row).toContainText('来源已不存在');await expect(row.getByRole('link',{name:'打开视图：Old source view',exact:true})).toHaveCount(0);
    await row.getByText('管理视图',{exact:true}).click();await row.getByRole('button',{name:'用当前条件更新',exact:true}).click();await expect(row.getByRole('region',{name:'确认更新视图条件',exact:true})).toContainText('全部文章');await row.getByRole('button',{name:'确认更新条件',exact:true}).click();await row.getByRole('link',{name:'打开视图：Old source view',exact:true}).click();await expect(page).toHaveURL(web.origin+'/admin/reader');
  }finally{await browser.close();await web?.stop();}
});

test('saved views honor a late list 401 even after a successful in-flight creation',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,release:(()=>void)|undefined,expired=false;let reads=0;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;if(expired||!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/library')return {items:[],nextCursor:null,filters:{sources:[],categories:[],topics:[]}};
      if(url.pathname==='/api/admin/reader/views'&&req.method==='GET'){reads++;if(reads===1)return {items:[]};await gate;expired=true;res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/reader/views'&&req.method==='POST')return {id:'late-private',name:'Private late view',filters:{q:'private-late-query'},version:1,createdAt:'2026-10-29T00:00:00.000Z',updatedAt:'2026-10-29T00:00:00.000Z'};
    }));
    const context=await browser.newContext();await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader');await page.locator('summary').filter({hasText:/^常用视图$/}).click();const section=page.getByRole('region',{name:'常用视图',exact:true});await expect(section.getByRole('button',{name:'刷新视图列表',exact:true})).toBeEnabled();
    await section.getByRole('button',{name:'刷新视图列表',exact:true}).click();await expect.poll(()=>reads).toBe(2);const add=section.getByRole('form',{name:'保存常用视图',exact:true});await add.getByRole('textbox',{name:'视图名称',exact:true}).fill('Private late view');await add.getByRole('button',{name:'保存当前条件为视图',exact:true}).click();await expect(section.getByRole('link',{name:'打开视图：Private late view',exact:true})).toBeVisible();
    release!();await expect(page).toHaveURL(/\/admin\/login/);await expect(section).toHaveCount(0);await expect(page.getByText('private-late-query')).toHaveCount(0);
  }finally{release?.();await browser.close();await web?.stop();}
});

test('saved views merge a delayed initial directory with completed creates, edits and deletes',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,release:(()=>void)|undefined,releaseRefresh:(()=>void)|undefined,reads=0;const gate=new Promise<void>(resolve=>{release=resolve;}),refreshGate=new Promise<void>(resolve=>{releaseRefresh=resolve;});
  const old:SavedReaderView={id:'preexisting',name:'Preexisting view',filters:{},version:1,createdAt:'2026-10-29T00:00:00.000Z',updatedAt:'2026-10-29T00:00:00.000Z'};
  const stale:SavedReaderView={...old,id:'created',name:'Edited new copy',version:2},writes:string[]=[];
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(!url.pathname.startsWith('/api/admin/'))return;if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/library')return {items:[],nextCursor:null,filters:{sources:[],categories:[],topics:[]}};
      if(url.pathname==='/api/admin/reader/views'&&req.method==='GET'){reads++;if(reads===1){await gate;return {items:[old]};}await refreshGate;return {items:[old,stale]};}
      if(url.pathname.startsWith('/api/admin/reader/views')&&req.method!=='GET'){writes.push(req.method!);if(req.method==='DELETE')return {deleted:true};let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);return {...stale,name:body.name,version:req.method==='POST'?1:body.expectedVersion+1};}
    }));
    const context=await browser.newContext();await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader');await page.locator('summary').filter({hasText:/^常用视图$/}).click();const section=page.getByRole('region',{name:'常用视图',exact:true});await expect(section).toBeVisible();const add=section.getByRole('form',{name:'保存常用视图',exact:true});await add.getByRole('textbox',{name:'视图名称',exact:true}).fill('New copy');await add.getByRole('button',{name:'保存当前条件为视图',exact:true}).click();let row=section.getByRole('region',{name:'视图：New copy',exact:true});await expect(row).toBeVisible();await row.getByText('管理视图',{exact:true}).click();await row.getByRole('textbox',{name:'视图名称',exact:true}).fill('Edited new copy');await row.getByRole('button',{name:'保存名称',exact:true}).click();row=section.getByRole('region',{name:'视图：Edited new copy',exact:true});await expect(row).toBeVisible();
    release!();const existing=section.getByRole('region',{name:'视图：Preexisting view',exact:true});await expect(existing).toBeVisible();await expect(row).toBeVisible();
    await section.getByRole('button',{name:'刷新视图列表',exact:true}).click();await expect.poll(()=>reads).toBe(2);await existing.getByText('管理视图',{exact:true}).click();await existing.getByRole('button',{name:'删除视图',exact:true}).click();await existing.getByRole('button',{name:'确认删除',exact:true}).click();await expect(existing).toHaveCount(0);
    await row.getByRole('textbox',{name:'视图名称',exact:true}).fill('Latest edited copy');await row.getByRole('button',{name:'保存名称',exact:true}).click();row=section.getByRole('region',{name:'视图：Latest edited copy',exact:true});await expect(row).toBeVisible();releaseRefresh!();await expect(section.getByRole('button',{name:'刷新视图列表',exact:true})).toBeEnabled();await expect(existing).toHaveCount(0);await expect(row).toBeVisible();assert.deepEqual(writes,['POST','PATCH','DELETE','PATCH']);
  }finally{release?.();releaseRefresh?.();await browser.close();await web?.stop();}
});

test('category management keeps drafts separate and recovers a stale rename in place',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  let category={id:'agents',name:'Agent',version:1};
  const writes:number[]=[];
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/site/categories')return {items:[category]};
      if(url.pathname==='/api/admin/reader/topics')return {items:[]};
      if(url.pathname==='/api/admin/categories/agents'&&req.method==='PATCH'){
        let text='';for await(const chunk of req)text+=chunk;
        const {name,expectedVersion}=JSON.parse(text);writes.push(expectedVersion);
        if(expectedVersion!==category.version){res.statusCode=409;return {detail:'分类已改变，请重新载入'};}
        category={...category,name,version:category.version+1};return category;
      }
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    await visit(page,web.origin+'/admin/reader/categories');
    await expect(page).toHaveURL(/\/admin\/reader\/taxonomy#categories$/);
    await expect(page.locator('aside a[aria-current="page"]')).toHaveText(['分类与主题管理']);
    await expect(page.getByRole('heading',{name:'主题',exact:true})).toBeVisible();
    const add=page.getByRole('textbox',{name:'新增分类'});
    await add.fill('新增分类草稿');
    const row=page.getByRole('listitem');
    await row.getByRole('button',{name:'改名'}).click();
    const name=row.getByRole('textbox');
    await expect(name).toBeFocused();
    const save=row.getByRole('button',{name:'保存',exact:true});
    await expect(save).toBeDisabled();
    await name.fill('Agent 工程');
    category={...category,name:'另一窗口已改名',version:2};
    await name.press('Enter');
    await expect(row.getByRole('alert')).toBeVisible();
    await expect(name).toHaveValue('Agent 工程');
    await row.getByRole('button',{name:'核对已保存版本'}).click();
    await expect(row).toContainText('另一窗口已改名');
    await expect(name).toHaveValue('Agent 工程');
    await expect(name).toBeFocused();
    await save.click();
    await expect(page.getByRole('status',{name:'操作提示'})).toContainText('分类已保存');
    await expect(add).toHaveValue('新增分类草稿');
    assert.deepEqual(writes,[1,2]);
    const filter=page.getByRole("searchbox",{name:"搜索分类"});
    await filter.fill("Agent");
    await row.getByRole("button",{name:"改名 Agent 工程"}).click();
    await name.fill("智能体开发");
    await name.press("Enter");
    await expect(page.getByText(/不符合当前搜索条件/)).toBeVisible();
    await expect(filter).toBeFocused();
    await expect(filter).toHaveValue("Agent");
    await expect(add).toHaveValue("新增分类草稿");
  }finally{await browser.close();await web?.stop();}
});

test('a slow category catalog check cannot replace a confirmed rename',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  let category={id:'agents',name:'Agent',version:1},delay=false;
  const checkStarted=Promise.withResolvers<void>(),releaseCheck=Promise.withResolvers<void>();
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/topics')return {items:[]};
      if(url.pathname==='/api/site/categories'){
        const snapshot={items:[category]};
        if(delay){checkStarted.resolve();await releaseCheck.promise;}
        return snapshot;
      }
      if(url.pathname==='/api/admin/categories'&&req.method==='POST'){
        res.statusCode=409;return {detail:'分类名称已存在'};
      }
      if(url.pathname==='/api/admin/categories/agents'&&req.method==='PATCH'){
        category={...category,name:'Agent 工程',version:2};return category;
      }
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    await visit(page,web.origin+'/admin/reader/taxonomy');
    const add=page.getByRole('form',{name:'新增分类'});
    await add.getByRole('textbox').fill('Agent');
    await add.getByRole('button',{name:'新增',exact:true}).click();
    delay=true;
    await add.getByRole('button',{name:'核对分类列表'}).click();
    await checkStarted.promise;
    const row=page.getByRole('listitem');
    await row.getByRole('button',{name:'改名 Agent',exact:true}).click();
    await row.getByRole('textbox').fill('Agent 工程');
    await row.getByRole('button',{name:'保存',exact:true}).click();
    await expect(page.getByRole('status',{name:'操作提示'})).toContainText('分类已保存');
    releaseCheck.resolve();
    await expect(add.getByRole('status')).toBeVisible();
    await expect(row.getByRole('button',{name:'改名 Agent 工程',exact:true})).toBeVisible();
  }finally{releaseCheck.resolve();await browser.close();await web?.stop();}
});

test('topic management creates and renames topics and updates library, article and bulk choices',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  let topics=[{slug:'mcp',name:'MCP 与工具调用',definition:'Existing tools topic',version:1,articleCount:2}];
  const writes:Array<{method:string;body:unknown}>=[];
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/categories')return {items:[{id:'uncategorized',name:'待分类'}]};
      if(url.pathname==='/api/site/topics')return {topics};
      if(!url.pathname.startsWith('/api/admin/'))return;
      if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname.startsWith('/api/admin/reader/topics')){
        if(req.method==='GET')return {items:topics};
        assert.equal(req.headers['x-csrf-token'],'test-csrf');let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);writes.push({method:req.method!,body});
        if(req.method==='POST'){const topic={slug:'topic-new',name:body.name,definition:body.definition,version:1,articleCount:0};topics=[...topics,topic];return topic;}
        const topic=topics.find(t=>t.slug===url.pathname.split('/').at(-1))!;Object.assign(topic,{name:body.name,definition:body.definition,version:topic.version+1});return topic;
      }
      const state={articleId:'topic-book',starred:false,status:'to-read',version:0,updatedAt:null};
      if(url.pathname==='/api/admin/reader/views'&&req.method==='GET')return {items:[]};
      if(url.pathname==='/api/admin/reader/library')return {items:[{id:'topic-book',title:'Topic article',source:'Source',category:null,topicSlugs:['mcp'],withdrawn:false,classificationVersion:0,state,matches:[]}],nextCursor:null,filters:{sources:[],categories:[{id:'uncategorized',name:'待分类'}],topics}};
      if(url.pathname==='/api/admin/reader/articles/topic-book')return {article:{id:'topic-book',title:'Topic article',classificationVersion:0,category:null,topicSlugs:['mcp']},state,note:{articleId:'topic-book',text:'',version:0,updatedAt:null},currentSnapshot:null};
    }));
    const context=await browser.newContext({viewport:{width:390,height:844}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();
    await visit(page,web.origin+'/admin/reader/topics');
    await expect(page).toHaveURL(/\/admin\/reader\/taxonomy#topics$/);
    const add=page.getByRole('form',{name:'新增主题',exact:true});await expect(add).toBeHidden();await page.getByRole('button',{name:'新增主题',exact:true}).click();await add.getByRole('textbox',{name:'主题名称',exact:true}).fill('模型压缩');await add.getByRole('textbox',{name:'主题说明',exact:true}).fill('压缩与量化 <img src=x>');await add.getByRole('button',{name:'新增主题',exact:true}).click();
    await expect(page.getByRole('region',{name:'模型压缩',exact:true})).toContainText('0篇');assert.equal(await page.locator('img[src="x"]').count(),0);
    const existing=page.getByRole('region',{name:'MCP 与工具调用',exact:true});await existing.getByText('编辑主题',{exact:true}).click();
    await existing.getByRole('textbox',{name:'主题名称',exact:true}).fill('工具与协议');await existing.getByRole('textbox',{name:'主题说明',exact:true}).fill('Revised tools description');await existing.getByRole('button',{name:'保存主题',exact:true}).click();
    const updated=page.getByRole('region',{name:'工具与协议',exact:true});await expect(updated).toContainText('Revised tools description');await updated.getByRole('link',{name:'查看2篇文章',exact:true}).click();await expect(page).toHaveURL(/topic=mcp/);
    await expect(page.getByRole('combobox',{name:'主题',exact:true})).toBeVisible();await expect(page.getByRole('combobox',{name:'主题',exact:true})).toHaveValue('mcp');await expect(page.getByRole('combobox',{name:'主题',exact:true}).getByRole('option',{name:'模型压缩',exact:true})).toHaveCount(1);
    await page.getByRole('checkbox',{name:'选择 Topic article',exact:true}).check();await page.getByRole('button',{name:'批量整理',exact:true}).click();const organizer=page.getByRole('dialog');await organizer.getByRole('button',{name:'添加模型压缩',exact:true}).click();await organizer.getByRole('button',{name:'关闭',exact:true}).click();await expect(organizer).toHaveCount(0);
    await page.getByRole('link',{name:'Topic article',exact:true}).click();await expect(page.getByRole('checkbox',{name:'工具与协议',exact:true})).toBeChecked();await expect(page.getByRole('checkbox',{name:'模型压缩',exact:true})).not.toBeChecked();
    await page.getByRole('link',{name:'新增或编辑主题',exact:true}).click();
    await expect(page).toHaveURL(/\/admin\/reader\/taxonomy#topics$/);
    await expect(page.getByRole('heading',{name:'主题',exact:true})).toBeFocused();
    assert.deepEqual(writes,[{method:'POST',body:{name:'模型压缩',definition:'压缩与量化 <img src=x>'}},{method:'PATCH',body:{name:'工具与协议',definition:'Revised tools description',expectedVersion:1}}]);
  }finally{await browser.close();await web?.stop();}
});

test('topic management compares conflicting versions without losing drafts and clears private controls on expiry',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  let topic={slug:'stable-topic',name:'Existing topic',definition:'Saved description',version:1,articleCount:3},conflict=true,catalogOffline=false;
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/categories')return {items:[{id:'agents',name:'Agent',version:1}]};
      if(!url.pathname.startsWith('/api/admin/'))return;
      if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/topics'&&req.method==='GET'){
        if(catalogOffline){res.statusCode=503;return {detail:'主题目录暂不可用'};}
        return {items:[topic]};
      }
      if(req.method==='PATCH'){let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);if(conflict){topic={...topic,name:'Concurrent name',definition:'Other window saved',version:2};res.statusCode=409;return {detail:'主题已改变'};}assert.equal(body.expectedVersion,2);assert.equal(body.name,'Concurrent name');topic={...topic,...body,version:3};return topic;}
    }));
    const context=await browser.newContext({viewport:{width:1440,height:900}});await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader/taxonomy');
    const categoryDraft=page.getByRole('textbox',{name:'新增分类',exact:true});
    await categoryDraft.fill('Keep category draft');
    const sections=page.getByRole('navigation',{name:'管理区块',exact:true});
    await sections.getByRole('link',{name:'主题',exact:true}).press('Enter');
    await expect(page.getByRole('heading',{name:'主题',exact:true})).toBeFocused();
    const add=page.getByRole('form',{name:'新增主题',exact:true});await page.getByRole('button',{name:'新增主题',exact:true}).click();await add.getByRole('textbox',{name:'主题名称',exact:true}).fill('Keep new draft');await add.getByRole('textbox',{name:'主题说明',exact:true}).fill('Keep new description');
    const editor=page.getByRole('region',{name:/^(Existing topic|Concurrent name)$/});await editor.getByText('编辑主题',{exact:true}).click();await editor.getByRole('textbox',{name:'主题说明',exact:true}).fill('Unsaved conflicting description');
    catalogOffline=true;
    await page.goBack();
    await expect(page).toHaveURL(/\/admin\/reader\/taxonomy$/);
    await page.waitForFunction(()=>(globalThis as {__reactRouterDataRouter?:DataRouter}).__reactRouterDataRouter?.state.location.hash==="");
    await expect(categoryDraft).toHaveValue('Keep category draft');
    await expect(editor.getByRole('textbox',{name:'主题说明',exact:true})).toHaveValue('Unsaved conflicting description');
    catalogOffline=false;
    await sections.getByRole('link',{name:'分类',exact:true}).click();
    await expect(page.getByRole('heading',{name:'分类',exact:true})).toBeFocused();
    await expect(categoryDraft).toHaveValue('Keep category draft');
    await sections.getByRole('link',{name:'主题',exact:true}).click();
    await expect(editor.getByRole('textbox',{name:'主题说明',exact:true})).toHaveValue('Unsaved conflicting description');
    page.once('dialog',dialog=>dialog.dismiss());
    await editor.getByRole('link',{name:'查看3篇文章',exact:true}).click();
    await expect(page).toHaveURL(/\/admin\/reader\/taxonomy#topics$/);
    await expect(editor.getByRole('textbox',{name:'主题说明',exact:true})).toHaveValue('Unsaved conflicting description');
    await editor.getByRole('button',{name:'保存主题',exact:true}).click();
    await expect(editor.getByRole('alert')).toContainText('输入已保留');await expect(editor.getByRole('textbox',{name:'主题说明',exact:true})).toHaveValue('Unsaved conflicting description');
    await editor.getByRole('button',{name:'核对已保存版本',exact:true}).click();await expect(editor.getByRole('textbox',{name:'主题说明',exact:true})).toHaveValue('Unsaved conflicting description');await expect(editor.getByRole('textbox',{name:'主题名称',exact:true})).toHaveValue('Concurrent name');await expect(editor).toContainText('Other window saved');await expect(add.getByRole('textbox',{name:'主题名称',exact:true})).toHaveValue('Keep new draft');
    await editor.getByRole('button',{name:'放弃本项草稿'}).click();
    await expect(editor.getByRole('button',{name:'编辑主题'})).toBeFocused();
    await editor.getByRole('button',{name:'编辑主题'}).click();
    await expect(editor.getByRole('textbox',{name:'主题说明',exact:true})).toHaveValue('Other window saved');
    conflict=false;await editor.getByRole('textbox',{name:'主题说明',exact:true}).fill('Final description');await editor.getByRole('button',{name:'保存主题',exact:true}).click();await expect(page.getByRole('status',{name:'操作提示'})).toContainText('主题已保存');await expect(add.getByRole('textbox',{name:'主题说明',exact:true})).toHaveValue('Keep new description');
    await context.clearCookies();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page).toHaveURL(/\/admin\/login/);await expect(page.getByRole('textbox',{name:'主题说明',exact:true})).toHaveCount(0);assert(!(await page.content()).includes('Keep new draft'));
  }finally{await browser.close();await web?.stop();}
});

test('topic refresh failure after a successful save preserves every draft and can be retried without saving twice',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  let topics=[{slug:'first',name:'First topic',definition:'First saved',version:1,articleCount:1},{slug:'second',name:'Second topic',definition:'Second saved',version:1,articleCount:0}],failNext=false,failures=0;
  const writes:string[]=[];
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/categories')return {items:[]};
      if(!url.pathname.startsWith('/api/admin/'))return;
      if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/topics'&&req.method==='GET'){
        if(failNext){failNext=false;failures++;res.statusCode=503;return {detail:'Directory temporarily unavailable'};}return {items:topics};
      }
      if(req.method==='PATCH'||req.method==='POST'){
        let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);writes.push(req.method);failNext=true;
        if(req.method==='POST'){const topic={slug:'created',name:body.name,definition:body.definition,version:1,articleCount:0};topics=[...topics,topic];return topic;}
        const topic=topics.find(t=>t.slug==='first')!;Object.assign(topic,{definition:body.definition,version:2});return topic;
      }
    }));
    const context=await browser.newContext();await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);const page=await context.newPage();await visit(page,web.origin+'/admin/reader/taxonomy#topics');
    await page.getByRole('button',{name:'新增主题',exact:true}).click();
    const add=page.getByRole('form',{name:'新增主题',exact:true}),first=page.getByRole('region',{name:'First topic',exact:true}),second=page.getByRole('region',{name:'Second topic',exact:true});
    await add.getByRole('textbox',{name:'主题名称',exact:true}).fill('New topic draft');await add.getByRole('textbox',{name:'主题说明',exact:true}).fill('New description draft');
    await second.getByText('编辑主题',{exact:true}).click();await second.getByRole('textbox',{name:'主题说明',exact:true}).fill('Other row unsaved draft');
    await first.getByText('编辑主题',{exact:true}).click();await first.getByRole('textbox',{name:'主题说明',exact:true}).fill('Successfully saved description');await first.getByRole('button',{name:'保存主题',exact:true}).click();await expect.poll(()=>failures).toBe(1);
    await expect(page.getByRole('button',{name:'重试刷新主题列表',exact:true})).toBeVisible();await expect(add.getByRole('textbox',{name:'主题名称',exact:true})).toHaveValue('New topic draft');await expect(add.getByRole('textbox',{name:'主题说明',exact:true})).toHaveValue('New description draft');await expect(second.getByRole('textbox',{name:'主题说明',exact:true})).toHaveValue('Other row unsaved draft');await expect(page.getByRole('status',{name:'操作提示'})).toContainText('主题已保存');
    await page.getByRole('button',{name:'重试刷新主题列表',exact:true}).click();await expect(first.getByRole('paragraph').filter({hasText:'Successfully saved description'})).toBeVisible();await expect(second.getByRole('textbox',{name:'主题说明',exact:true})).toHaveValue('Other row unsaved draft');assert.deepEqual(writes,['PATCH']);
    await add.getByRole('button',{name:'新增主题',exact:true}).click();await expect.poll(()=>failures).toBe(2);await expect(page.getByRole('button',{name:'重试刷新主题列表',exact:true})).toBeVisible();await expect(second.getByRole('textbox',{name:'主题说明',exact:true})).toHaveValue('Other row unsaved draft');
    await page.getByRole('button',{name:'重试刷新主题列表',exact:true}).click();await expect(page.getByRole('region',{name:'New topic draft',exact:true})).toBeVisible();assert.deepEqual(writes,['PATCH','POST']);
    await context.clearCookies();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page).toHaveURL(/\/admin\/login/);await expect(second).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

test('article notes render safe GFM Markdown, keep editing after a save and finish in read mode',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  let note={
    articleId:'md-note',
    text:'# 主标题\n\n## 副标题\n\n**重点加粗** 与 ~~废弃~~\n\n- 列表一\n- 列表二\n\n[安全链接](https://example.com/a) ![图表](https://example.com/pic.png)\n\n<img src=x onerror=alert(1)>\n\n[危险](javascript:alert(1))\n\n| 列一 | 列二 |\n| --- | --- |\n| 1 | 2 |',
    version:1,
    updatedAt:null,
  };
  const state={articleId:'md-note',starred:false,status:'to-read',version:0,updatedAt:null};
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/items/md-note')return itemDetail({id:'md-note',title:'Markdown Note Article'});
      if(url.pathname==='/api/site/engagement')return {items:[]};
      if(url.pathname.startsWith('/api/admin/')){
        if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
        if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
        if(url.pathname==='/api/admin/reader/articles/md-note'&&req.method==='GET')return {state,note};
        if(url.pathname==='/api/admin/reader/articles/md-note/note'&&req.method==='PUT'){
          let body='';for await(const chunk of req)body+=chunk;
          const patch=JSON.parse(body);
          note={...note,text:patch.text,version:note.version+1};
          return note;
        }
      }
    }));
    const context=await browser.newContext({viewport:{width:1280,height:800}});
    await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);
    const page=await context.newPage();
    await visit(page,web.origin+'/items/md-note');
    const bottomNote=page.getByLabel('站主私人阅读').locator('.reader-note');
    await expect(bottomNote.locator('h3',{hasText:'主标题'})).toBeVisible();
    await expect(bottomNote.locator('h4',{hasText:'副标题'})).toBeVisible();
    await expect(bottomNote.locator('strong',{hasText:'重点加粗'})).toBeVisible();
    await expect(bottomNote.locator('del',{hasText:'废弃'})).toBeVisible();
    await expect(bottomNote.locator('li',{hasText:'列表一'})).toBeVisible();
    await expect(bottomNote.locator('table')).toBeVisible();
    await expect(bottomNote.locator('a[href="https://example.com/a"][target="_blank"][rel="noopener noreferrer"]')).toBeVisible();
    await expect(bottomNote.locator('a[href="https://example.com/pic.png"]')).toHaveText('图片：图表');
    assert.equal(await bottomNote.locator('img').count(),0);
    assert.equal(await bottomNote.locator('a[href^="javascript:"]').count(),0);
    await expect(bottomNote.locator('span',{hasText:'危险'})).toBeVisible();
    await expect(page.getByRole('textbox',{name:'文章笔记',exact:true})).toHaveCount(0);

    await page.getByRole('button',{name:'编辑笔记',exact:true}).click();
    const win=page.getByRole('dialog',{name:'文章笔记',exact:true});
    const editor=win.getByRole('textbox',{name:'文章笔记',exact:true});
    await expect(editor).toHaveValue(note.text);
    await editor.fill('# 更新标题\n\n新段落');
    await win.getByRole('button',{name:'立即保存',exact:true}).click();
    await expect(win.locator('.note-window-status')).toHaveText("已同步");
    await expect(editor).toHaveValue('# 更新标题\n\n新段落');
    await win.getByRole('button',{name:'阅读',exact:true}).click();
    await expect(editor).toHaveCount(0);
    await expect(win.locator('.reader-note h3',{hasText:'更新标题'})).toBeVisible();
    await expect(bottomNote.locator('h3',{hasText:'更新标题'})).toBeVisible();
  }finally{await browser.close();await web?.stop();}
});

test('floating note window can move, resize, maximize, minimize, persist geometry without content, allow passage selection and clear on expiry',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  const note={articleId:'float-ui',text:'# 浮窗笔记\n\nSaved float note',version:1,updatedAt:null};
  const state={articleId:'float-ui',starred:false,status:'to-read',version:0,updatedAt:null};
  const bodyHtml='<p>这是可以选中划线的第一段文字，用于确认浮窗不会遮挡正文操作。</p>'+'<p>补充阅读段落。</p>'.repeat(10);
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/items/float-ui')return itemDetail({id:'float-ui',title:'Floating Note Article',bodyHtml});
      if(url.pathname==='/api/site/engagement')return {items:[]};
      if(url.pathname.startsWith('/api/admin/')){
        if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
        if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
        if(url.pathname==='/api/admin/reader/articles/float-ui'&&req.method==='GET')return {state,note};
        if(url.pathname.endsWith('/note')&&req.method==='PUT'){res.statusCode=503;return {};}
        if(url.pathname==='/api/admin/reader/articles/float-ui/annotations'&&req.method==='GET')return {items:[],currentBodyKey:'v1'};
      }
    }));
    const context=await browser.newContext({viewport:{width:1280,height:800}});
    await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);
    const page=await context.newPage();
    await visit(page,web.origin+'/items/float-ui');
    await page.getByLabel('阅读设置',{exact:true}).click();
    await page.getByRole('group',{name:'正文宽度'}).getByRole('radio',{name:'宽',exact:true}).check();
    await page.keyboard.press('Escape');
    const openNote=page.getByRole('button',{name:'笔记',exact:true});
    const bodyRight=await page.getByRole('region',{name:'文章正文'}).evaluate(el=>el.getBoundingClientRect().right);
    await expect(openNote).toBeInViewport();
    assert((await openNote.boundingBox())!.x>=bodyRight,'note tools should stay outside the reading column');
    await openNote.click();
    const win=page.getByRole('dialog',{name:'文章笔记',exact:true});
    await expect(win).toHaveAttribute('data-mode','normal');
    await expect(win.locator('.reader-note h3',{hasText:'浮窗笔记'})).toBeVisible();

    const beforeMove=(await win.boundingBox())!;
    const header=win.locator('.note-window-header');
    const hb=(await header.boundingBox())!;
    await page.mouse.move(hb.x+40,hb.y+hb.height/2);
    await page.mouse.down();
    await page.mouse.move(hb.x+40-120,hb.y+hb.height/2-60,{steps:4});
    await page.mouse.up();
    const afterMove=(await win.boundingBox())!;
    assert(afterMove.x<beforeMove.x-80,'window should move left');
    assert(afterMove.y<beforeMove.y-30,'window should move up');

    const se=win.locator('.note-resize[data-resize="se"]');
    const sb=(await se.boundingBox())!;
    await page.mouse.move(sb.x+sb.width/2,sb.y+sb.height/2);
    await page.mouse.down();
    await page.mouse.move(sb.x+sb.width/2+70,sb.y+sb.height/2+50,{steps:4});
    await page.mouse.up();
    const afterResize=(await win.boundingBox())!;
    assert(afterResize.width>afterMove.width+50,'window should grow wider');
    assert(afterResize.height>afterMove.height+30,'window should grow taller');

    await win.getByRole('button',{name:'最大化',exact:true}).click();
    await expect(win).toHaveAttribute('data-mode','maximized');
    const maxBox=(await win.boundingBox())!;
    assert(maxBox.width>=1240&&maxBox.height>=760,'maximized window fills viewport');
    await win.getByRole('button',{name:'还原',exact:true}).click();
    await expect(win).toHaveAttribute('data-mode','normal');
    const restoredBox=(await win.boundingBox())!;
    assert(Math.abs(restoredBox.width-afterResize.width)<=2);

    await win.getByRole('button',{name:'编辑',exact:true}).click();
    const editor=win.getByRole('textbox',{name:'文章笔记',exact:true});
    await editor.fill('Floating window unsaved draft');
    await win.getByRole('button',{name:'最小化',exact:true}).click();
    await expect(win).toHaveAttribute('data-mode','minimized');
    await expect(win.getByText('保存结果未确认',{exact:true})).toBeVisible();
    await expect(editor).toHaveCount(0);
    await win.getByRole('button',{name:'还原',exact:true}).click();
    await expect(win).toHaveAttribute('data-mode','normal');
    await expect(editor).toHaveValue('Floating window unsaved draft');

    await win.getByRole('button',{name:'关闭',exact:true}).click();
    await expect(win).toHaveCount(0);
    await expect(page.getByText('文章笔记尚未保存，请打开笔记窗口处理。',{exact:true})).toBeVisible();
    const reopen=page.getByRole('button',{name:'笔记（保存结果未确认）',exact:true});
    await expect(reopen).toBeFocused();
    // Select as soon as the editor reappears, before a deferred focus could clear the range.
    const paragraph=page.getByRole('region',{name:'文章正文'}).locator('p').first();
    await paragraph.evaluate(el=>{
      const observer=new MutationObserver(()=>{
        if(!document.querySelector('[role="dialog"] textarea'))return;
        observer.disconnect();
        const range=new Range();range.setStart(el.firstChild!,2);range.setEnd(el.firstChild!,10);
        const sel=getSelection()!;sel.removeAllRanges();sel.addRange(range);
      });
      observer.observe(document.body,{subtree:true,childList:true});
    });
    await reopen.click();
    await expect(editor).toHaveValue('Floating window unsaved draft');
    await expect(editor).toBeFocused();
    await expect(page.getByRole('group',{name:'选中文字操作'})).toBeVisible();
    assert.equal(await page.evaluate(()=>getSelection()?.toString()),'可以选中划线的第');

    const stored=await page.evaluate(()=>window.localStorage.getItem('agidawn:reader-note-window'));
    assert(stored,'window geometry should be stored');
    assert(!stored.includes('Floating window unsaved draft'));
    assert(!stored.includes('Saved float note'));
    const parsed=JSON.parse(stored) as {x:number;y:number;width:number;height:number};
    assert(Math.abs(parsed.width-afterResize.width)<=2&&Math.abs(parsed.height-afterResize.height)<=2);

    page.once('dialog',d=>d.accept());
    await page.reload();
    await page.getByRole('button',{name:'笔记（有草稿）',exact:true}).click();
    await expect(win.getByRole('button',{name:'恢复草稿'})).toBeVisible();
    const persistedBox=(await win.boundingBox())!;
    assert(Math.abs(persistedBox.x-afterResize.x)<=2&&Math.abs(persistedBox.y-afterResize.y)<=2);
    assert(Math.abs(persistedBox.width-afterResize.width)<=2&&Math.abs(persistedBox.height-afterResize.height)<=2);

    await context.clearCookies();
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await expect(win).toHaveCount(0);
    assert(!(await page.content()).includes('Saved float note'));
  }finally{await browser.close();await web?.stop();}
});

test('private library expands formatted whole notes inline, handles 401 expiry and opens editor via #note-editor',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,expireDetail=false;
  const noteText='# 书库展开标题\n\n**加粗结论**\n\n- 要点 A';
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/categories')return {items:[{id:'uncategorized',name:'待分类'}]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
      if(!url.pathname.startsWith('/api/admin/'))return;
      if(expireDetail||!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
      if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test-csrf'};
      if(url.pathname==='/api/admin/reader/views')return {items:[]};
      if(url.pathname==='/api/admin/reader/library'){
        return {
          items:[{
            id:'lib-note',title:'Library note article',source:'Source',withdrawn:false,category:null,topicSlugs:[],
            classificationVersion:0,state:{articleId:'lib-note',starred:false,status:'reading',version:1,updatedAt:null},
            note:{snippet:'书库展开标题 加粗结论',updatedAt:'2026-10-29T01:02:03Z'},
            annotationCount:0,annotationUpdatedAt:null,matches:url.searchParams.has('q')?[{field:'note',snippet:'书库展开标题 加粗结论'}]:[],
          }],
          nextCursor:null,
          filters:{sources:[{id:'source',name:'Source'}],categories:[{id:'uncategorized',name:'待分类'}],topics:[]},
        };
      }
      if(url.pathname==='/api/admin/reader/articles/lib-note'){
        if(expireDetail){res.statusCode=401;return {};}
        return {
          article:{id:'lib-note',title:'Library note article',classificationVersion:0,category:null,topicSlugs:[]},
          state:{articleId:'lib-note',starred:false,status:'reading',version:1,updatedAt:null},
          note:{articleId:'lib-note',text:noteText,version:1,updatedAt:'2026-10-29T01:02:03Z'},
          currentSnapshot:null,
        };
      }
    }));
    const context=await browser.newContext({viewport:{width:1280,height:800}});
    await context.addCookies([{name:'testowner',value:'1',url:web.origin}]);
    const page=await context.newPage();
    await visit(page,web.origin+'/admin/reader?q=加粗');
    await expect(page.locator('mark',{hasText:'加粗'})).toBeVisible();
    await visit(page,web.origin+'/admin/reader');
    await expect(page.getByText('文章笔记：书库展开标题 加粗结论',{exact:true})).toBeVisible();

    const summary=page.locator('summary',{hasText:'展开文章笔记'});
    await summary.click();
    await expect(page.locator('.reader-note h3',{hasText:'书库展开标题'})).toBeVisible();
    await expect(page.locator('.reader-note strong',{hasText:'加粗结论'})).toBeVisible();
    await expect(page.getByText('文章笔记：书库展开标题 加粗结论',{exact:true})).toHaveCount(0);

    await summary.click();
    await expect(page.getByText('文章笔记：书库展开标题 加粗结论',{exact:true})).toBeVisible();

    await page.getByRole('link',{name:'编辑笔记',exact:true}).click();
    await expect(page).toHaveURL(/\/admin\/reader\/articles\/lib-note#note-editor$/);
    const win=page.getByRole('dialog',{name:'文章笔记',exact:true});
    const editor=win.getByRole('textbox',{name:'文章笔记',exact:true});
    await expect(editor).toHaveValue(noteText);
    await expect(editor).toBeFocused();

    await visit(page,web.origin+'/admin/reader');
    await expect(page.getByRole('heading',{name:'私人书库',exact:true})).toBeVisible();
    expireDetail=true;
    await page.locator('summary',{hasText:'展开文章笔记'}).click();
    await expect(page).toHaveURL(/\/admin\/login/);
    await expect(page.getByText('Library note article',{exact:true})).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

test("private article reuses its loader, discards downloads during logout and unmounts on a write 401", async () => {
  const browser = await chromium.launch();
  const base = "/api/admin/reader/articles/session";
  const file = Promise.withResolvers<void>(), logout = Promise.withResolvers<void>();
  let articleReads = 0, downloads = 0, expired = false;
  const web = await startWebServer(fakeApi(async (url, res) => {
    if (url.pathname === "/api/site/categories") return {items: []};
    if (url.pathname === "/api/site/topics") return {topics: []};
    if (expired) { res.statusCode = 401; return {}; }
    if (url.pathname === "/api/admin/me") return {name: "Owner", csrf: "test"};
    if (url.pathname === base) {
      articleReads++;
      return {article: {id: "session", title: "Private fixture", classificationVersion: 0, category: null, topicSlugs: []},
        state: {starred: false, status: "to-read", version: 0}, note: {text: "private note", version: 1}, currentSnapshot: null};
    }
    if (url.pathname === base + "/note.md") {
      await file.promise;
      res.setHeader("Content-Type", "text/markdown");
      res.end("private note");
    }
    if (url.pathname === "/api/auth/logout") {
      await logout.promise;
      res.statusCode = 204;
      res.end();
    }
    if (url.pathname === base + "/state") { expired = true; res.statusCode = 401; return {}; }
  }));
  try {
    const context = await browser.newContext();
    await context.addCookies([{name: "testowner", value: "1", url: web.origin}]);
    const page = await context.newPage();
    const url = web.origin + "/admin/reader/articles/session";
    await visit(page, url);
    const download = page.getByRole("button", {name: "导出文章笔记 Markdown", exact: true});
    await expect(download).toBeEnabled();
    assert.equal(articleReads, 1);
    await page.getByRole("button",{name:"编辑笔记",exact:true}).click();
    const note = page.getByRole("dialog",{name:"文章笔记"}).getByLabel("文章笔记");
    await note.fill("keep this draft");
    page.once("dialog", dialog => dialog.dismiss());
    await page.evaluate(() => document.querySelector<HTMLFormElement>('form[action="/api/auth/logout"]')!.requestSubmit());
    await expect(note).toHaveValue("keep this draft");
    await note.fill("private note");
    page.on("download", () => downloads++);
    await Promise.all([
      page.waitForRequest("**/session/note.md"),
      page.getByRole("dialog", {name: "文章笔记"}).getByRole("button", {name: "导出 Markdown", exact: true}).click(),
    ]);
    const submitted = page.waitForRequest("**/api/auth/logout");
    await page.evaluate(() => document.querySelector<HTMLFormElement>('form[action="/api/auth/logout"]')!.requestSubmit());
    await submitted;
    const received = page.waitForResponse("**/session/note.md");
    file.resolve();
    await (await received).finished();
    // Locator actions wait for the outstanding native navigation, which must remain pending.
    await page.waitForTimeout(500);
    assert.equal(downloads, 0);
    const done = page.waitForResponse("**/api/auth/logout");
    logout.resolve();
    await done;
    assert.equal(downloads, 0);
    await visit(page, url);
    await page.getByRole("button", {name: "收藏文章", exact: true}).click();
    await expect(page).toHaveURL(u => u.pathname === "/admin/login");
    await expect(page.getByText("Private fixture")).toHaveCount(0);
  } finally {
    file.resolve(); logout.resolve();
    await browser.close(); await web.stop();
  }
});

test("unified note workspace avoids floating tools across viewports, switches tabs with drafts, quotes passages in-page, clusters markers, and guards backdrop drag", async () => {
  const browser = await chromium.launch();
  let web: WebServer | undefined;
  const id = "unified-workspace", base = "/api/admin/reader/articles/" + id;
  let note = { articleId: id, text: "", version: 0, updatedAt: null as string | null };
  const longSentence = "这是一段用于验证选区引文折叠、高度占比、颜色切换、以及在矮屏视口下不遮挡操作按钮的长句测试文字，确保只保留单一写作滚动区域并且底栏永远不会被挤出屏幕。";
  const bodyHtml = `<p>${longSentence}${longSentence}</p>` + "<p>中间对照阅读段落。</p>".repeat(18) + "<p>第一条同段句子。第二条同段句子。</p>";
  const marks = new Map<string, PassageAnnotation>();
  try {
    web = await startWebServer(fakeApi(async (url, res, req) => {
      if (url.pathname === "/api/site/items/" + id) return itemDetail({ id, title: "统一笔记工作台", bodyHtml });
      if (url.pathname === "/api/auth/session") return { authenticated: !!req.headers.cookie };
      if (!url.pathname.startsWith("/api/admin/")) return;
      if (!req.headers.cookie?.includes("testowner=1")) { res.statusCode = 401; return {}; }
      if (url.pathname === "/api/admin/me") return { name: "Owner", csrf: "unified-csrf" };
      if (url.pathname === base && req.method === "GET") return { state: { articleId: id, starred: false, status: "reading", version: 1, updatedAt: null }, note };
      if (url.pathname === base + "/note" && req.method === "PUT") {
        let raw = ""; for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        assert.equal(body.expectedVersion, note.version);
        note = { articleId: id, text: body.text, version: note.version + 1, updatedAt: "2026-12-17T12:00:00Z" };
        return note;
      }
      if (url.pathname.startsWith(base + "/annotations")) {
        if (req.method === "GET") return { items: [...marks.values()] };
        let raw = ""; for await (const chunk of req) raw += chunk;
        const data = JSON.parse(raw);
        if (req.method === "POST") {
          const created: PassageAnnotation = { ...data, id: "u-" + (marks.size + 1), version: 1 };
          marks.set(created.id, created);
          return created;
        }
        const markId = url.pathname.split("/").pop()!;
        const prev = marks.get(markId);
        if (!prev || prev.version !== data.expectedVersion) { res.statusCode = 409; return {}; }
        if (req.method === "PATCH") {
          const next = { ...prev, color: data.color, note: data.note, version: prev.version + 1 };
          marks.set(markId, next);
          return next;
        }
        if (req.method === "DELETE") { marks.delete(markId); return { deleted: true }; }
      }
    }));

    const context = await browser.newContext({ viewport: { width: 1024, height: 519 }, permissions: ["clipboard-read", "clipboard-write"] });
    await context.addCookies([{ name: "testowner", value: "1", url: web.origin }]);
    const page = await context.newPage();
    await visit(page, web.origin + "/items/" + id);

    const body = page.getByRole("region", { name: "文章正文" });
    const floatingTrigger = page.getByRole("button", { name: /^笔记/ });
    await expect(floatingTrigger).toBeVisible();

    // Check default placement at 1024x519 and 1440x900 never overlaps .floating-tools or clips off-screen.
    for (const vp of [{ width: 1024, height: 519 }, { width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(vp);
      await page.evaluate(() => window.localStorage.removeItem("agidawn:reader-note-window"));
      await floatingTrigger.click();
      const win = page.getByRole("dialog", { name: "文章笔记", exact: true });
      await expect(win).toBeVisible();
      const winBox = (await win.boundingBox())!;
      const toolsBox = (await page.locator(".floating-tools").boundingBox())!;
      assert.ok(winBox.x + winBox.width <= toolsBox.x, `at ${vp.width}x${vp.height} NoteWindow (${winBox.x}+${winBox.width}) overlaps floating-tools (${toolsBox.x})`);
      assert.ok(winBox.y >= 0 && winBox.y + winBox.height <= vp.height, `at ${vp.width}x${vp.height} NoteWindow exceeds viewport`);
      await floatingTrigger.click();
      await expect(win).toHaveCount(0);
    }

    // Return to 1024x519 and select the long first paragraph to open 选区笔记.
    await page.setViewportSize({ width: 1024, height: 519 });
    await body.locator("p").first().evaluate(el => {
      const r = new Range(); r.selectNodeContents(el.firstChild!);
      const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
    });
    const toolbar = page.getByRole("group", { name: "选中文字操作" });
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "笔记", exact: true }).click();

    const passageWin = page.getByRole("dialog", { name: "选区笔记", exact: true });
    const field = passageWin.getByLabel("笔记内容");
    await expect(field).toBeFocused();
    // Quote is collapsible and editor fits comfortably inside 519px height; header has no 完成 button, swatches live in quote footer.
    await expect(passageWin.getByRole("button", { name: "完成", exact: true })).toHaveCount(0);
    await expect(passageWin.locator(".passage-quote-footer .passage-swatches button")).toHaveCount(4);
    await expect(passageWin.locator(".note-window-header").getByRole("button", { name: "立即保存", exact: true })).toBeVisible();
    await expect(passageWin.locator(".note-window-header").getByRole("button", { name: "更多操作", exact: true })).toBeVisible();
    await expect(passageWin.getByRole("button", { name: /展开全文/ })).toBeVisible();
    const fieldBox = (await field.boundingBox())!;
    const counterBox = (await passageWin.locator(".passage-editor-foot").boundingBox())!;
    assert.ok(fieldBox.height >= 150, `expected roomy textarea at 1024x519, got ${fieldBox.height}px`);
    assert.ok(counterBox.y + counterBox.height <= 519, "editor counter clipped at 1024x519");

    // Escape inside textarea must NOT close the non-modal floating window.
    await field.fill("针对长段落的想法");
    await field.press("Escape");
    await expect(passageWin).toBeVisible();

    // Change highlight color inside the editor, then save & complete via Ctrl+Enter.
    await passageWin.getByRole("button", { name: "粉色下划线", exact: true }).click();
    await field.press("Control+Enter");
    await expect(passageWin).toHaveCount(0);
    await expect(page.getByRole("status",{name:"操作提示"})).toContainText("已为您自动保存");
    await expect.poll(() => marks.size).toBe(1);
    const savedMark = [...marks.values()][0]!;
    assert.equal(savedMark.color, "pink");
    assert.equal(savedMark.note, "针对长段落的想法");

    // Change color on existing mark right inside editor.
    await body.getByRole("button", { name: /查看选区笔记/ }).click();
    await expect(passageWin).toBeVisible();
    await passageWin.getByRole("button", { name: "蓝色下划线", exact: true }).click();
    await expect.poll(() => marks.get(savedMark.id)?.color).toBe("blue");
    await passageWin.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(passageWin).toHaveCount(0);

    // Click existing annotated highlight directly -> lightweight Peek Popover (Escape closes Peek).
    await body.locator("p").first().click({ position: { x: 20, y: 12 } });
    const peek = page.getByRole("dialog", { name: "选区笔记预览", exact: true });
    await expect(peek.getByText("针对长段落的想法", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(peek).toHaveCount(0);

    // Create two annotated highlights on the same last paragraph -> verify margin cluster badge "2".
    const lastP = body.locator("p").last();
    await lastP.scrollIntoViewIfNeeded();
    for (const [start, end, text] of [[0, 6, "同段第一批注"], [8, 14, "同段第二批注"]] as const) {
      await lastP.evaluate((el, [s, e]) => {
        const r = new Range(); r.setStart(el.firstChild!, s); r.setEnd(el.firstChild!, e);
        const sel = getSelection()!; sel.removeAllRanges(); sel.addRange(r);
      }, [start, end]);
      await toolbar.getByRole("button", { name: "笔记", exact: true }).click();
      await field.fill(text);
      await field.press("Control+Enter");
      await expect(passageWin).toHaveCount(0);
    }
    const clusterBtn = body.getByRole("button", { name: "查看此处 2 条选区笔记", exact: true });
    await expect(clusterBtn).toBeVisible();
    await clusterBtn.click();
    await expect(body.getByRole("button", { name: /同段第一批注/ })).toBeVisible();
    await expect(body.getByRole("button", { name: /同段第二批注/ })).toBeVisible();

    // Switch between tabs preserving whole-article draft, and test Quote-to-Article + in-page locate.
    await floatingTrigger.click();
    const listWin = page.getByRole("dialog", { name: "本文划线与笔记", exact: true });
    await expect(listWin).toBeVisible();
    await expect(listWin.getByRole("link", { name: "笔记回顾" })).toHaveCount(0);
    await expect(page.locator("#private-tools").getByRole("link", { name: "笔记回顾", exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "文章笔记", exact: true }).click();
    const articleWinDlg = page.getByRole("dialog", { name: "文章笔记", exact: true });
    await expect(articleWinDlg.getByRole("button", { name: "完成编辑", exact: true })).toHaveCount(0);
    await expect(articleWinDlg.getByRole("link", { name: "笔记回顾" })).toHaveCount(0);
    await expect(articleWinDlg.locator('.note-tip-wrap[data-tip="导出文章笔记 Markdown"]')).toBeVisible();
    await expect(page.getByRole("tab", { name: /^划线与笔记/ })).toHaveText("划线与笔记 3");
    const articleField = articleWinDlg.getByLabel("文章笔记");
    await articleField.fill("总览开头：");
    await page.getByRole("tab", { name: /^划线与笔记/ }).click();
    await expect.poll(() => note.text).toBe("总览开头：");
    await expect(page.getByRole("status", { name: "操作提示" })).toHaveText("已为您自动保存");
    await expect(listWin.getByRole("button", { name: "全部", exact: true })).toBeEnabled();
    await expect(listWin.getByRole("button", { name: "有笔记", exact: true })).toBeEnabled();
    await expect(listWin.getByRole("button", { name: "仅划线", exact: true })).toBeDisabled();
    const expandBtn = listWin.getByRole("button", { name: "展开全文", exact: true }).first();
    await expect(expandBtn).toBeVisible();
    await expandBtn.click();
    await expect(listWin.getByRole("button", { name: "收起", exact: true }).first()).toBeVisible();
    await listWin.getByRole("button", { name: "收起", exact: true }).first().click();
    await expect(listWin.getByRole("button", { name: "展开全文", exact: true }).first()).toBeVisible();
    await listWin.getByRole("button", { name: "更多操作", exact: true }).first().click();
    await page.getByRole("menuitem", { name: "添加到文章笔记", exact: true }).click();

    await expect(listWin).toBeVisible();
    await expect(listWin.locator(".passage-entry-badge.is-added").first()).toHaveText("已添加");
    const addToast = page.getByRole("status", { name: "操作提示" });
    await expect(addToast).toContainText("已添加到文章笔记");
    await addToast.getByRole("button", { name: "查看", exact: true }).click();

    await expect(articleWinDlg).toBeVisible();
    await expect(articleWinDlg).toContainText("总览开头：");
    await expect(articleWinDlg.getByRole("link", { name: "定位原文" })).toHaveCount(0);
    await expect(articleWinDlg.locator("blockquote.note-passage-quote")).toBeVisible();
    await articleWinDlg.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(articleField).toBeFocused();
    await expect(articleField).toHaveValue(/总览开头：/);
    await expect(articleField).toHaveValue(/\[定位原文\]\(#passage-/);
    await articleWinDlg.getByRole("button", { name: "立即保存", exact: true }).click();
    await expect(articleWinDlg.locator(".note-window-status")).toHaveText("已同步");
    await articleWinDlg.getByRole("button", { name: "阅读", exact: true }).click();

    // Scroll to bottom and click quoted blockquote inside rendered NoteMarkdown -> scrolls back to highlight without opening a new tab.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await articleWinDlg.locator("blockquote.note-passage-quote").click();
    await expect(body.locator("p").first()).toBeInViewport();
    await expect.poll(() => page.evaluate(() => CSS.highlights.get("passage-shared")?.size ?? 0)).toBeGreaterThan(0);

    // Drag-selecting inside share PassageDialog and releasing outside backdrop must NOT close it.
    await lastP.scrollIntoViewIfNeeded();
    await lastP.evaluate(el => {
      const r = new Range(); r.selectNodeContents(el.firstChild!);
      const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
    });
    await toolbar.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "分享摘录", exact: true }).click();
    const share = page.getByRole("dialog", { name: "分享这段文字", exact: true });
    const quoteBox = (await share.locator("blockquote").boundingBox())!;
    await page.mouse.move(quoteBox.x + 20, quoteBox.y + 10);
    await page.mouse.down();
    await page.mouse.move(4, 4, { steps: 3 });
    await page.mouse.up();
    await expect(share).toBeVisible();
  } finally {
    await browser.close();
    await web?.stop();
  }
});

test("passage editor preserves drafts on re-entry, serializes switches and color races, guards overwrite/delete, and restores list focus", async () => {
  const browser = await chromium.launch();
  let web: WebServer | undefined;
  const id = "passage-safety", base = "/api/admin/reader/articles/" + id;
  const bodyHtml = "<p>第一段可划线测试文字。这里还有后续。</p><p>第二段可划线测试文字。用于切换检验。</p>";
  const marks = new Map<string, PassageAnnotation>();
  let holdNextWrite: PromiseWithResolvers<void> | null = null;
  let failNextWriteStatus = 0;
  let failNextGetAnnotations = false;
  let startedWrites = 0;
  const writtenColors: string[] = [];
  const writtenNotes: string[] = [];
  try {
    web = await startWebServer(fakeApi(async (url, res, req) => {
      if (url.pathname === "/api/site/items/" + id) return itemDetail({ id, title: "选区并发保护", bodyHtml });
      if (url.pathname === "/api/auth/session") return { authenticated: !!req.headers.cookie };
      if (!url.pathname.startsWith("/api/admin/")) return;
      if (!req.headers.cookie?.includes("testowner=1")) { res.statusCode = 401; return {}; }
      if (url.pathname === "/api/admin/me") return { name: "Owner", csrf: "safety-csrf" };
      if (url.pathname === base && req.method === "GET") return { state: { articleId: id, starred: false, status: "reading", version: 1, updatedAt: null }, note: { articleId: id, text: "", version: 0, updatedAt: null } };
      if (url.pathname.startsWith(base + "/annotations")) {
        if (req.method === "GET") {
          if (failNextGetAnnotations) { failNextGetAnnotations = false; res.statusCode = 503; return {}; }
          return { items: [...marks.values()] };
        }
        let raw = ""; for await (const chunk of req) raw += chunk;
        const data = JSON.parse(raw);
        startedWrites++;
        if (holdNextWrite) { const p = holdNextWrite.promise; holdNextWrite = null; await p; }
        if (failNextWriteStatus) { res.statusCode = failNextWriteStatus; failNextWriteStatus = 0; return {}; }
        if (req.method === "POST") {
          writtenColors.push(data.color); writtenNotes.push(data.note);
          const created: PassageAnnotation = { ...data, id: "s-" + (marks.size + 1), version: 1 };
          marks.set(created.id, created);
          return created;
        }
        const markId = url.pathname.split("/").pop()!;
        const prev = marks.get(markId);
        if (!prev || prev.version !== data.expectedVersion) { res.statusCode = 409; return {}; }
        if (req.method === "PATCH") {
          writtenColors.push(data.color); writtenNotes.push(data.note);
          const next = { ...prev, color: data.color, note: data.note, version: prev.version + 1 };
          marks.set(markId, next);
          return next;
        }
        if (req.method === "DELETE") { marks.delete(markId); return { deleted: true }; }
      }
    }));

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addCookies([{ name: "testowner", value: "1", url: web.origin }]);
    const page = await context.newPage();
    await visit(page, web.origin + "/items/" + id);

    const body = page.getByRole("region", { name: "文章正文" });
    const toolbar = page.getByRole("group", { name: "选中文字操作" });
    const selectP = async (idx: number, endOffset: number) => {
      await body.locator("p").nth(idx).evaluate((el, end) => {
        const r = new Range(); r.setStart(el.firstChild!, 0); r.setEnd(el.firstChild!, end);
        const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
      }, endOffset);
      await expect(toolbar).toBeVisible();
    };

    // P0-1: Re-opening same passage while dirty preserves draft.
    await selectP(0, 8);
    await toolbar.getByRole("button", { name: "笔记", exact: true }).click();
    const win = page.getByRole("dialog", { name: "选区笔记", exact: true });
    const field = win.getByLabel("笔记内容");
    await field.fill("未保存草稿A");
    await selectP(0, 8);
    await toolbar.getByRole("button", { name: "笔记", exact: true }).click();
    await expect(field).toHaveValue("未保存草稿A");

    // P1-1: Color change during in-flight POST triggers follow-up PATCH and persists chosen color.
    const postHold = Promise.withResolvers<void>();
    holdNextWrite = postHold;
    const beforePost = startedWrites;
    await field.press("Control+s");
    await expect.poll(() => startedWrites).toBe(beforePost + 1);
    await win.getByRole("button", { name: "粉色下划线", exact: true }).click();
    await expect(win.locator(".note-window-status")).toHaveText("保存中…");
    postHold.resolve();
    await expect.poll(() => writtenColors.length).toBe(2);
    assert.deepEqual(writtenColors, ["yellow", "pink"]);
    await expect.poll(() => [...marks.values()][0]?.color).toBe("pink");
    await expect(win.locator(".note-window-status")).toHaveText("已同步");

    // P1-2: Peek color change on active open passage routes through active editor without 409.
    const m1Id = [...marks.keys()][0]!;
    await body.locator("p").first().click({ position: { x: 20, y: 12 } });
    const peek = page.getByRole("dialog", { name: "选区笔记预览", exact: true });
    await expect(peek).toBeVisible();
    await peek.getByRole("button", { name: "蓝色下划线", exact: true }).click();
    await expect.poll(() => marks.get(m1Id)?.color).toBe("blue");
    await peek.getByRole("button", { name: "关闭预览", exact: true }).click();

    // P0-5: During conflict review, regular 立即保存 and Ctrl+S are blocked; only 用当前草稿覆盖 saves.
    const conflictNote = "服务端冲突版本";
    marks.set(m1Id, { ...marks.get(m1Id)!, note: conflictNote, version: 9 });
    await field.fill("本地新草稿");
    await win.getByRole("button", { name: "立即保存", exact: true }).click();
    await expect(win.getByRole("alert")).toContainText("另一窗口变更");
    await win.getByRole("button", { name: "重新载入", exact: true }).click();
    await expect(win.getByText(conflictNote, { exact: true })).toBeVisible();
    const saveBtn = win.getByRole("button", { name: "立即保存", exact: true });
    await expect(saveBtn).toBeDisabled();
    const countBeforeCtrlS = writtenNotes.length;
    await field.press("Control+s");
    await page.waitForTimeout(200);
    assert.equal(writtenNotes.length, countBeforeCtrlS);
    await win.getByRole("button", { name: "用当前草稿覆盖", exact: true }).click();
    await expect.poll(() => marks.get(m1Id)?.note).toBe("本地新草稿");

    // P0-2: Switching passage while save fails stays on current passage, then switches once save succeeds.
    await field.fill("切换前失败草稿");
    failNextWriteStatus = 503;
    await selectP(1, 8);
    await toolbar.getByRole("button", { name: "笔记", exact: true }).click();
    await expect(win.getByRole("alert")).toContainText("保存结果未确认");
    await expect(field).toHaveValue("切换前失败草稿");
    await win.getByRole("button", { name: "重新载入", exact: true }).click();
    await win.getByRole("button", { name: "用当前草稿覆盖", exact: true }).click();
    await expect.poll(() => marks.get(m1Id)?.note).toBe("切换前失败草稿");
    await expect(win.locator(".note-window-status")).toHaveText("已同步");

    const switchHold = Promise.withResolvers<void>();
    holdNextWrite = switchHold;
    await field.fill("切换前已排入保存");
    await selectP(1, 8);
    await toolbar.getByRole("button", { name: "笔记", exact: true }).click();
    // Still shows p1 until its save settles.
    await expect(win).toContainText("第一段可划线测试");
    switchHold.resolve();
    await expect(win).toContainText("第二段可划线测试");
    await expect(field).toHaveValue("");

    // P1-4: Delayed close after switching tab to 文章笔记 must NOT close 文章笔记.
    await field.fill("第二段笔记");
    await field.press("Control+s");
    await expect.poll(() => marks.size).toBe(2);
    const tabHold = Promise.withResolvers<void>();
    holdNextWrite = tabHold;
    await field.fill("第二段改写");
    await win.getByRole("button", { name: "关闭", exact: true }).click();
    await page.getByRole("tab", { name: "文章笔记", exact: true }).click();
    const articleWin = page.getByRole("dialog", { name: "文章笔记", exact: true });
    await expect(articleWin).toBeVisible();
    tabHold.resolve();
    const autoSaved=page.getByRole("status",{name:"操作提示"}).getByText("已为您自动保存",{exact:true});
    await expect(autoSaved).toBeVisible();
    await expect(articleWin).toBeVisible();
    await expect(autoSaved).toHaveCount(0);

    // P2-3: Switching back to Passages resumes p2; returning to list & editing p1 then backing out restores list focus.
    await page.getByRole("tab", { name: /划线与笔记/ }).click();
    await expect(win).toContainText("第二段可划线测试");
    await win.getByRole("button", { name: "返回划线列表", exact: true }).click();
    await expect(autoSaved).toHaveCount(0);
    await page.locator(`[data-passage-edit="${m1Id}"]`).click();
    await win.getByRole("button", { name: "返回划线列表", exact: true }).click();
    await expect(page.locator(`[data-passage-edit="${m1Id}"]`)).toBeFocused();
    // Returning without edits must not claim auto-save again.
    await page.waitForTimeout(200);
    await expect(autoSaved).toHaveCount(0);

    // P1-3a/b/c: Clear note confirms if unsaved edit exists; Peek delete failure reopen NoteWindow.
    await page.locator(`[data-passage-edit="${m1Id}"]`).click();
    await field.fill("未提交新想法");
    await win.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "仅删除笔记（保留划线）", exact: true }).click();
    await page.getByRole("dialog", { name: "仅删除笔记", exact: true }).getByRole("button", { name: "取消", exact: true }).click();
    await expect(field).toHaveValue("未提交新想法");
    await win.getByRole("button", { name: "立即保存", exact: true }).click();
    await expect.poll(() => marks.get(m1Id)?.note).toBe("未提交新想法");
    await expect(win.locator(".note-window-status")).toHaveText("已同步");
    await win.getByRole("button", { name: "关闭", exact: true }).click();

    // P1-3c: Peek delete fails + compare fails -> 重新载入 opens NoteWindow visibly.
    await body.locator("p").first().click({ position: { x: 20, y: 12 } });
    await expect(peek).toBeVisible();
    await peek.getByRole("button", { name: "删除", exact: true }).click();
    const delDlg = page.getByRole("dialog", { name: "删除划线和笔记", exact: true });
    failNextWriteStatus = 503;
    failNextGetAnnotations = true;
    await delDlg.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(delDlg.getByRole("alert")).toBeVisible();
    await delDlg.getByRole("button", { name: "重新载入", exact: true }).click();
    await expect(win).toBeVisible();
    await expect(win.getByRole("alert")).toContainText("暂时无法载入");

    // P0: After failed Peek delete reloads into editor, cancelling a 2nd delete keeps editor & unsaved edits open.
    await win.getByRole("button", { name: "重新载入", exact: true }).click();
    await expect(win.getByRole("alert")).toHaveCount(0);
    await field.fill("取消二次删除应保留");
    await win.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "删除划线和笔记", exact: true }).click();
    await page.getByRole("dialog", { name: "删除划线和笔记", exact: true }).getByRole("button", { name: "取消", exact: true }).click();
    await expect(win).toBeVisible();
    await expect(field).toHaveValue("取消二次删除应保留");
    await expect(win.locator(".note-window-status")).toHaveText("未保存");
    await expect(autoSaved).toHaveCount(0);

    // P0: Reverting B->A after an unconfirmed write enters conflict review instead of silently adopting server B.
    await win.getByRole("button", { name: "立即保存", exact: true }).click();
    await expect.poll(() => marks.get(m1Id)?.note).toBe("取消二次删除应保留");
    await expect(win.locator(".note-window-status")).toHaveText("已同步");
    failNextWriteStatus = 503;
    await field.fill("服务端已落库B");
    await win.getByRole("button", { name: "立即保存", exact: true }).click();
    await expect(win.getByRole("alert")).toContainText("保存结果未确认");
    marks.set(m1Id, { ...marks.get(m1Id)!, note: "服务端已落库B", version: marks.get(m1Id)!.version + 1 });
    await field.fill("取消二次删除应保留");
    await win.getByRole("button", { name: "重新载入", exact: true }).click();
    await expect(win.getByText("服务端已落库B", { exact: true })).toBeVisible();
    await expect(field).toHaveValue("取消二次删除应保留");
    await win.getByRole("button", { name: "用当前草稿覆盖", exact: true }).click();
    await expect.poll(() => marks.get(m1Id)?.note).toBe("取消二次删除应保留");
    await expect(win.locator(".note-window-status")).toHaveText("已同步");

    // P1-2: Clicking toolbar color swatch on an open blank new passage creates the highlight immediately.
    await selectP(1, 3);
    await body.locator("p").nth(1).evaluate(el => {
      const r = new Range(); r.setStart(el.firstChild!, 10); r.setEnd(el.firstChild!, 14);
      const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
    });
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "笔记", exact: true }).click();
    await expect(field).toHaveValue("");
    await body.locator("p").nth(1).evaluate(el => {
      const r = new Range(); r.setStart(el.firstChild!, 10); r.setEnd(el.firstChild!, 14);
      const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
    });
    await expect(toolbar).toBeVisible();
    const beforeToolbarColor = marks.size;
    await toolbar.getByRole("button", { name: "粉色下划线", exact: true }).click();
    await expect.poll(() => marks.size).toBe(beforeToolbarColor + 1);

    // Card list UX: highlight-only filter, card menu keyboard/Escape layering, and delete-cancel stays on list.
    await win.getByRole("button", { name: "返回划线列表", exact: true }).click();
    const listDlg = page.getByRole("dialog", { name: "本文划线与笔记", exact: true });
    await expect(listDlg).toBeVisible();
    const highlightFilter = listDlg.getByRole("button", { name: "仅划线", exact: true });
    await expect(highlightFilter).toBeEnabled();
    await highlightFilter.click();
    const addNoteBtn = listDlg.getByRole("button", { name: "添加笔记", exact: true });
    await expect(addNoteBtn).toBeVisible();
    const cardMore = listDlg.getByRole("button", { name: "更多操作", exact: true });
    await cardMore.focus();
    await page.keyboard.press("ArrowDown");
    const cardMenu = page.getByRole("menu");
    await expect(cardMenu).toBeVisible();
    const menuBox = (await cardMenu.boundingBox())!;
    assert.ok(menuBox.y >= 0 && menuBox.y + menuBox.height <= 800 && menuBox.x + menuBox.width <= 1280, "card menu must not clip outside viewport");
    await page.keyboard.press("Escape");
    await expect(cardMenu).toHaveCount(0);
    await expect(listDlg).toBeVisible();
    await expect(cardMore).toBeFocused();
    await cardMore.click();
    await page.getByRole("menuitem", { name: "删除划线", exact: true }).click();
    const delHighlightDlg = page.getByRole("dialog", { name: "删除划线", exact: true });
    await delHighlightDlg.getByRole("button", { name: "取消", exact: true }).click();
    await expect(listDlg).toBeVisible();
    await cardMore.click();
    await page.getByRole("menuitem", { name: "删除划线", exact: true }).click();
    await page.getByRole("dialog", { name: "删除划线", exact: true }).getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(listDlg.getByRole("button", { name: "全部", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(highlightFilter).toBeDisabled();
  } finally {
    holdNextWrite?.resolve();
    await browser.close();
    await web?.stop();
  }
});

test("workspace covers search isolation, tooltip/focus Escape, resize clamping, quote bounds/fences, conflict overflow at 519px, and snapshot flex pane", async () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let web: WebServer | undefined;
  const id = "ui-edge-cases", base = "/api/admin/reader/articles/" + id;
  const quoteText = "[ref]: https://example.org\n含有```ts未闭合代码围栏的摘录文字，以及足够长的文本用于在矮屏窗口内验证折叠展开与冲突对照时输入框不会被裁剪。".repeat(2);
  const bodyHtml = `<p>${quoteText}</p>` + "<p>普通对照段落内容。</p>".repeat(12);
  const articleBody = { html: bodyHtml, parallel: [{ block: 0, original: "Original paragraph." }], outline: [], language: "translation" as const, contentLanguage: "zh" as const, complete: true, readingMinutes: 2 };
  const bKey = passageBodyKey(articleBody)!;
  const initialMark: PassageAnnotation = {
    id: "m-edge", bodyKey: bKey, start: 0, end: quoteText.length, quote: quoteText,
    color: "yellow", note: "仅私密预览可见词", version: 1,
  };
  let articleNote = { articleId: id, text: "", version: 0, updatedAt: null as string | null };
  let failAnnotationSave = false;
  try {
    web = await startWebServer(fakeApi(async (url, res, req) => {
      if (url.pathname === "/api/site/items/" + id) return itemDetail({ id, title: "边缘场景检验", body: articleBody });
      if (url.pathname === "/api/auth/session") return { authenticated: !!req.headers.cookie };
      if (!url.pathname.startsWith("/api/admin/")) return;
      if (!req.headers.cookie?.includes("testowner=1")) { res.statusCode = 401; return {}; }
      if (url.pathname === "/api/admin/me") return { name: "Owner", csrf: "edge-csrf" };
      if (url.pathname === "/api/admin/reader/snapshots/snap-edge" && req.method === "GET") {
        return {
          id: "snap-edge", articleId: id, title: "边缘快照", sourceName: "Fixture", author: "Author",
          originalUrl: "https://example.org/article", publishedAt: null, discoveredAt: FIXTURE_AT,
          bodyRevision: 1, createdAt: FIXTURE_AT, status: "complete", quality: "ready",
          issues: [], resources: [], contentLanguage: "zh", bodyHtml, outline: [],
        };
      }
      if (url.pathname === base && req.method === "GET") return { state: { articleId: id, starred: false, status: "reading", version: 1, updatedAt: null }, note: articleNote };
      if (url.pathname === base + "/note" && req.method === "PUT") {
        let raw = ""; for await (const chunk of req) raw += chunk;
        const b = JSON.parse(raw);
        articleNote = { articleId: id, text: b.text, version: articleNote.version + 1, updatedAt: FIXTURE_AT };
        return articleNote;
      }
      if (url.pathname === base + "/annotations" && req.method === "GET") return { items: [initialMark] };
      if (url.pathname.startsWith(base + "/annotations/") && req.method === "PATCH") {
        if (failAnnotationSave) { res.statusCode = 409; return {}; }
      }
    }));
    browser = await chromium.launch();

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies([{ name: "testowner", value: "1", url: web.origin }]);
    const page = await context.newPage();

    // P1-7: Article search ignores margin preview text.
    await visit(page, web.origin + "/items/" + id + "?q=" + encodeURIComponent("仅私密预览可见词"));
    await expect(page.getByText("当前页面未找到关键词", { exact: true })).toBeVisible();

    // P1-6: Permanent tooltip nodes do not block Escape from Focus Mode.
    const focusBtn = page.getByRole("button", { name: "开启专注模式", exact: true });
    await focusBtn.click();
    await expect(page.getByRole("button", { name: "退出专注模式", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "开启专注模式", exact: true })).toBeVisible();

    // P1-5: Hover margin marker shows tooltip, Escape dismisses; keyboard focus keeps tooltip across mouse leave.
    const marker = page.getByRole("button", { name: /查看选区笔记/ });
    const markerBox = (await marker.boundingBox())!;
    await page.mouse.move(markerBox.x + markerBox.width / 2, markerBox.y + markerBox.height / 2);
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await page.mouse.move(0, 0);
    await marker.focus();
    await expect(tooltip).toBeVisible();
    await page.mouse.move(markerBox.x + markerBox.width / 2, markerBox.y + markerBox.height / 2);
    await page.mouse.move(0, 0);
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);

    // P1-12: Resize viewport 1440 -> 1024 and hard-right drag keep NoteWindow clear of .floating-tools.
    const openBtn = page.getByRole("button", { name: /^笔记/ });
    await openBtn.click();
    await page.getByRole("tab", { name: "文章笔记", exact: true }).click();
    const articleWin = page.getByRole("dialog", { name: "文章笔记", exact: true });
    await expect(articleWin).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 680 });
    const hb = (await articleWin.locator(".note-window-header").boundingBox())!;
    await page.mouse.move(hb.x + 24, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + 320, hb.y + hb.height / 2, { steps: 3 });
    await page.mouse.up();
    const winBox1024 = (await articleWin.boundingBox())!;
    const toolsBox1024 = (await page.locator(".floating-tools").boundingBox())!;
    assert.ok(winBox1024.x + winBox1024.width <= toolsBox1024.x, `Expected NoteWindow (${winBox1024.x + winBox1024.width}) left of floating-tools (${toolsBox1024.x})`);

    // P0-3, P1-9b, P2-1, P2-2, P2-4, P2-6:
    const articleField = articleWin.getByLabel("文章笔记");
    await articleField.fill("KEEP_SEL");
    await articleField.evaluate(el => { (el as HTMLTextAreaElement).setSelectionRange(0, 8); });
    // P2-4: Keyboard ArrowRight moves focus & switches tab.
    const articleTab = page.getByRole("tab", { name: "文章笔记", exact: true });
    await articleTab.focus();
    await page.keyboard.press("ArrowRight");
    const passagesTab = page.getByRole("tab", { name: /划线与笔记/ });
    await expect(passagesTab).toBeFocused();
    await expect(passagesTab).toHaveAttribute("aria-selected", "true");
    // Quote from list keeps user in list with "已添加" badge and action toast; "查看" opens preview with clickable blockquote & closed fence.
    const listDialog = page.getByRole("dialog", { name: "本文划线与笔记", exact: true });
    await listDialog.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "添加到文章笔记", exact: true }).click();
    await expect(listDialog).toBeVisible();
    await expect(listDialog.locator(".passage-entry-badge.is-added")).toHaveText("已添加");
    await page.getByRole("status", { name: "操作提示" }).getByRole("button", { name: "查看", exact: true }).click();
    await expect(articleWin).toContainText("[ref]: https://example.org");
    await expect(articleWin.getByRole("link", { name: "定位原文" })).toHaveCount(0);
    const quoteBlock = articleWin.locator("blockquote.note-passage-quote");
    await expect(quoteBlock).toBeVisible();
    await quoteBlock.click();
    await expect.poll(() => page.evaluate(() => CSS.highlights.get("passage-shared")?.size ?? 0)).toBeGreaterThan(0);
    await page.getByRole("button", { name: "逐段对照", exact: true }).click();
    await expect(page.getByText("Original paragraph.", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => CSS.highlights.get("passage-shared")?.size ?? 0)).toBeGreaterThan(0);

    await articleWin.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(articleField).toHaveValue(/^KEEP_SEL/);
    await expect(articleField).toHaveValue(/\[定位原文\]\(#passage-/);

    // P2-1: Minimize and restore keeps caret position.
    await articleField.evaluate(el => { (el as HTMLTextAreaElement).setSelectionRange(4, 4); });
    await articleWin.getByRole("button", { name: "最小化", exact: true }).click();
    await articleWin.getByRole("button", { name: "还原", exact: true }).click();
    await expect(articleField).toBeFocused();
    assert.equal(await articleField.evaluate(el => (el as HTMLTextAreaElement).selectionStart), 4);

    // P0-4: Near-20000 note rejects over-limit quote cleanly.
    const bigText = "a".repeat(19950);
    await articleField.fill(bigText);
    await passagesTab.click();
    await page.getByRole("dialog", { name: "本文划线与笔记", exact: true }).getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "添加到文章笔记", exact: true }).click();
    await expect(articleWin.getByText(/20,000 字上限/)).toBeVisible();
    await expect(articleField).toHaveValue(bigText);

    // P1-14: At 1024x519 with expanded quote + conflict review, textarea stays reachable inside scrollable pane.
    await page.setViewportSize({ width: 1024, height: 519 });
    await passagesTab.click();
    await page.getByRole("dialog").locator('[data-passage-edit="m-edge"]').click();
    const pWin = page.getByRole("dialog", { name: "选区笔记", exact: true });
    await pWin.getByRole("button", { name: /展开全文/ }).click();
    failAnnotationSave = true;
    const pField = pWin.getByLabel("笔记内容");
    await pField.fill("冲突草稿");
    await pWin.getByRole("button", { name: "立即保存", exact: true }).click();
    await expect(pWin.getByRole("alert")).toBeVisible();
    await pField.scrollIntoViewIfNeeded();
    await expect(pField).toBeVisible();
    assert.ok(((await pField.boundingBox())?.height ?? 0) >= 120);
    articleNote = { articleId: id, text: "来自快照测试 [定位原文](#passage-" + bKey + "-0-" + quoteText.length + ")", version: 1, updatedAt: FIXTURE_AT };

    // P1-9a + P1-16: Direct visit to snapshot page has link href and flex pane layout.
    const page2 = await context.newPage();
    await visit(page2, web.origin + "/admin/reader/snapshots/snap-edge");
    await expect(page2.getByRole("link", { name: "定位原文", exact: true })).toHaveAttribute("href", `/items/${id}#passage-${bKey}-0-${quoteText.length}`);
    await page2.getByRole("button", { name: "编辑笔记", exact: true }).click();
    const snapWin = page2.getByRole("dialog", { name: "文章笔记", exact: true });
    await expect(snapWin).toBeVisible();
    const snapTa = snapWin.getByLabel("文章笔记");
    assert.ok(((await snapTa.boundingBox())?.height ?? 0) >= 140);
  } finally {
    await browser?.close();
    await web?.stop();
  }
});

test("article note UX: add-to-note stays put with view toast, clickable quotes support legacy & drag-select, shortcuts toggle views, and maximized split view syncs", async () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let web: WebServer | undefined;
  const id = "note-ux-refinement", base = "/api/admin/reader/articles/" + id;
  const p1 = "第一段用于测试新格式引文定位和点击跳转行为。";
  const p2 = "第二段用于测试旧版破折号定位链接的兼容渲染。";
  const p3 = "第三段用于在编辑状态下从正文选区直接插入光标。";
  const bodyHtml = `<p>${p1}</p><p>${p2}</p><p>${p3}</p>` + "<p>用于支撑滚动距离的普通正文段落内容。</p>".repeat(22);
  const articleBody = { html: bodyHtml, parallel: [], outline: [], language: "translation" as const, contentLanguage: "zh" as const, complete: true, readingMinutes: 3 };
  const bKey = passageBodyKey(articleBody)!;
  const p2Start = p1.length + 1;
  const p2End = p2Start + p2.length;
  let articleNote = {
    articleId: id,
    text: `普通说明段落\n\n> ${p2}\n\n—— [定位原文](#passage-${bKey}-${p2Start}-${p2End})`,
    version: 1,
    updatedAt: FIXTURE_AT,
  };
  const marks: PassageAnnotation[] = [
    { id: "m-new", bodyKey: bKey, start: 0, end: p1.length, quote: p1, color: "yellow", note: "", version: 1 },
  ];
  try {
    web = await startWebServer(fakeApi(async (url, res, req) => {
      if (url.pathname === "/api/site/items/" + id) return itemDetail({ id, title: "笔记交互升级", body: articleBody });
      if (url.pathname === "/api/auth/session") return { authenticated: !!req.headers.cookie };
      if (!url.pathname.startsWith("/api/admin/")) return;
      if (!req.headers.cookie?.includes("testowner=1")) { res.statusCode = 401; return {}; }
      if (url.pathname === "/api/admin/me") return { name: "Owner", csrf: "ux-csrf" };
      if (url.pathname === base && req.method === "GET") return { state: { articleId: id, starred: false, status: "reading", version: 1, updatedAt: null }, note: articleNote };
      if (url.pathname === base + "/note" && req.method === "PUT") {
        let raw = ""; for await (const chunk of req) raw += chunk;
        const b = JSON.parse(raw);
        articleNote = { articleId: id, text: b.text, version: articleNote.version + 1, updatedAt: FIXTURE_AT };
        return articleNote;
      }
      if (url.pathname === base + "/annotations" && req.method === "GET") return { items: marks };
    }));
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addCookies([{ name: "testowner", value: "1", url: web.origin }]);
    const page = await context.newPage();
    await visit(page, web.origin + "/items/" + id);

    // 1. Non-empty note opens in read preview by default; legacy "—— [定位原文]" hides standalone link.
    await page.getByRole("button", { name: /^笔记/ }).click();
    const articleWin = page.getByRole("dialog", { name: "文章笔记", exact: true });
    await expect(articleWin).toBeVisible();
    await expect(articleWin.getByRole("button", { name: "阅读", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(articleWin.getByRole("button", { name: "双栏", exact: true })).toHaveCount(0);
    await expect(articleWin.getByRole("link", { name: "定位原文" })).toHaveCount(0);
    const legacyQuote = articleWin.locator("blockquote.note-passage-quote").first();
    await expect(legacyQuote).toContainText(p2);

    // 2. Drag-selecting inside clickable blockquote must NOT trigger locate; clicking and Enter both locate.
    await page.evaluate(() => CSS.highlights?.delete("passage-shared"));
    const lqBox = (await legacyQuote.boundingBox())!;
    await page.mouse.move(lqBox.x + 20, lqBox.y + lqBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(lqBox.x + 120, lqBox.y + lqBox.height / 2, { steps: 3 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => CSS.highlights.get("passage-shared")?.size ?? 0), 0);
    await page.evaluate(() => window.getSelection()?.removeAllRanges());

    await legacyQuote.click();
    await expect.poll(() => page.evaluate(() => CSS.highlights.get("passage-shared")?.size ?? 0)).toBeGreaterThan(0);

    await page.evaluate(() => CSS.highlights?.delete("passage-shared"));
    await legacyQuote.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => page.evaluate(() => CSS.highlights.get("passage-shared")?.size ?? 0)).toBeGreaterThan(0);

    // 3. Double-clicking clickable blockquote does NOT enter edit; double-clicking normal prose enters edit.
    await legacyQuote.dblclick();
    await expect(articleWin.getByRole("textbox", { name: "文章笔记" })).toHaveCount(0);
    await articleWin.locator("p", { hasText: "普通说明段落" }).dblclick();
    const editor = articleWin.getByRole("textbox", { name: "文章笔记", exact: true });
    await expect(editor).toBeFocused();

    // 4. Escape in textarea returns to read preview without closing window; Ctrl+E toggles views; second Escape closes window.
    await editor.press("Escape");
    await expect(articleWin).toBeVisible();
    await expect(editor).toHaveCount(0);
    await expect(articleWin.getByRole("button", { name: "阅读", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Control+e");
    await expect(editor).toBeFocused();
    await page.keyboard.press("Control+e");
    await expect(editor).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(articleWin).toHaveCount(0);

    // 5. Add from Passages list stays in list, shows "已添加" badge, and toast "查看" opens preview highlighting new quote.
    await page.getByRole("button", { name: /^笔记/ }).click();
    await page.getByRole("tab", { name: /划线与笔记/ }).click();
    const listWin = page.getByRole("dialog", { name: "本文划线与笔记", exact: true });
    await expect(listWin.locator(".passage-entry-badge.is-added")).toHaveCount(0);
    await listWin.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "添加到文章笔记", exact: true }).click();
    await expect(listWin).toBeVisible();
    await expect(listWin.locator(".passage-entry-badge.is-added")).toHaveText("已添加");
    const addToast = page.getByRole("status", { name: "操作提示" });
    await expect(addToast).toContainText("已添加到文章笔记");
    await addToast.getByRole("button", { name: "查看", exact: true }).click();
    await expect(articleWin).toBeVisible();
    await expect(articleWin.getByRole("button", { name: "阅读", exact: true })).toHaveAttribute("aria-pressed", "true");
    const addedQuote = articleWin.locator("blockquote.note-passage-quote").last();
    await expect(addedQuote).toContainText(p1);
    await expect(addedQuote).toHaveAttribute("data-just-added", "true");

    // 6. When article note is in edit mode, selecting text in body and clicking "添加到文章笔记" inserts at caret without leaving edit mode.
    await articleWin.getByRole("button", { name: "编辑", exact: true }).click();
    await editor.fill("前缀插入点\n\n后缀保留");
    await editor.evaluate(el => {
      const ta = el as HTMLTextAreaElement;
      ta.setSelectionRange(5, 5);
      ta.blur();
    });
    const body = page.getByRole("region", { name: "文章正文" });
    const targetP = body.locator("p", { hasText: p3 });
    await targetP.scrollIntoViewIfNeeded();
    await targetP.evaluate(el => {
      const r = new Range(); r.selectNodeContents(el.firstChild!);
      const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
    });
    const toolbar = page.getByRole("group", { name: "选中文字操作" });
    await toolbar.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "添加到文章笔记", exact: true }).click();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(new RegExp(`^前缀插入点[\\s\\S]*${p3}[\\s\\S]*后缀保留$`));

    // 7. Maximized split view: toggle appears only when maximized, renders live preview + save button, syncs scroll, exits on restore.
    await articleWin.getByRole("button", { name: "最大化", exact: true }).click();
    await expect(articleWin).toHaveAttribute("data-mode", "maximized");
    const splitBtn = articleWin.getByRole("button", { name: "双栏", exact: true });
    await expect(splitBtn).toBeVisible();
    await splitBtn.click();
    await expect(splitBtn).toHaveAttribute("aria-pressed", "true");
    await expect(articleWin.getByRole("button", { name: "立即保存", exact: true })).toBeVisible();
    const previewPane = articleWin.locator(".note-window-split-preview");
    await expect(previewPane).toBeVisible();
    const longNote = Array.from({ length: 45 }, (_, idx) => `第 ${idx + 1} 段笔记内容用于验证双栏同步滚动与实时预览渲染。`).join("\n\n");
    await editor.fill(longNote + "\n\n**实时双栏标记**");
    await expect(previewPane.locator("strong", { hasText: "实时双栏标记" })).toBeVisible();

    await editor.evaluate(el => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2); });
    await expect.poll(() => previewPane.evaluate(el => el.scrollTop)).toBeGreaterThan(20);

    await articleWin.getByRole("button", { name: "还原", exact: true }).click();
    await expect(articleWin).toHaveAttribute("data-mode", "normal");
    await expect(splitBtn).toHaveCount(0);
    await expect(editor).toHaveValue(longNote + "\n\n**实时双栏标记**");
  } finally {
    await browser?.close();
    await web?.stop();
  }
});
