import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {chromium,expect} from './browser.ts';
import {fakeApi,itemDetail,startWebServer,toastIcon,visit} from './web-server.ts';
import type {ResearchHit,ResearchProgress,ResearchQuestion,ResearchRef} from '../../../modules/reader/contracts.ts';

const root='/api/admin/reader',base=root+'/questions';
const stamp='2026-12-01T08:00:00Z';
const hit:ResearchHit={key:'archive:archive-one',field:'archive',title:'恢复任务',articleId:'worker',source:'工程实践',
  author:'早期作者',archivedAt:stamp,discoveredAt:stamp,publishedAt:null,text:'Record a checkpoint after every step.',revision:2,part:1,block:2,fingerprint:'a'.repeat(32)};

test('topic review is opt-in, selects evidence, follows duplicates and stops stale downloads',async()=>{
  const topic={id:'progress',question:'如何从检查点恢复长任务？',pins:[],memo:'已有记录',version:3,
    tracking:true,unread:0,createdAt:stamp,updatedAt:stamp};
  const entry={quote:hit.text,field:'archive' as const,source:hit.source,author:hit.author,title:hit.title,
    publishedAt:null,discoveredAt:stamp,path:'/admin/reader/snapshots/abc#research-block-2',sameAs:null};
  const report:ResearchProgress={question:topic.question,version:topic.version,fingerprint:'b'.repeat(64),
    unavailable:1,moreSeen:0,moreIncoming:0,materials:[
      {...entry,number:1,group:'pinned'},
      {...entry,number:2,group:'seen',title:'恢复日志',quote:'先检查磁盘空间。'},
      {...entry,number:3,group:'incoming',title:'验证恢复点',quote:'先校验检查点，再恢复执行。'},
      {...entry,number:4,group:'incoming',sameAs:1,title:'保留任务状态'},
    ]};
  let reads=0,downloads=0;
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'fixture'};
    if(url.pathname===root+'/research')return {questions:[{...topic,pinCount:0}],recent:[],local:false,answers:false};
    if(url.pathname===base+'/progress')return {question:topic,inbox:[],pinned:[]};
    if(url.pathname!==base+'/progress/progress')return;
    if(req.method==='GET'){
      reads++;
      if(reads===1){res.statusCode=503;return {};}
      return report;
    }
    assert.equal(req.method,'POST');assert.equal(req.headers['x-csrf-token'],'fixture');
    let body='';for await(const chunk of req)body+=chunk;
    assert.deepEqual(JSON.parse(body),{fingerprint:report.fingerprint,numbers:[3]});
    downloads++;
    if(downloads===2){res.statusCode=409;return {detail:'材料已更新'};}
    return {format:'agidawn-research-v1',materials:[report.materials[2]]};
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1280,height:850}});
    const button=(name:string)=>page.getByRole('button',{name,exact:true});
    await visit(page,web.origin+'/admin/reader/research');
    await page.getByRole('button',{name:/如何从检查点/}).click();
    const memo=page.getByRole('textbox',{name:'专题笔记'});
    await memo.fill('未保存的想法');assert.equal(reads,0);
    await button('对照线索').press('Enter');
    await expect(page.getByRole('alert')).toContainText('未能读取研究材料');
    await button('刷新材料').click();
    await expect(page.getByText('已选 2 / 4')).toBeVisible();
    await expect(page.getByText(/1 条材料已更新/)).toBeVisible();
    await button('与 [1] 摘录相同').click();
    await expect(page.getByRole('article').filter({hasText:'恢复任务'})).toBeFocused();
    await page.getByRole('checkbox',{name:'选用摘录 1'}).uncheck();
    await page.getByRole('checkbox',{name:'选用摘录 3'}).uncheck();
    await expect(button('下载研究材料')).toBeDisabled();
    await page.getByRole('checkbox',{name:'选用摘录 3'}).check();
    const download=page.waitForEvent('download');await button('下载研究材料').click();
    const file=await download;
    assert.equal(file.suggestedFilename(),'research-materials.json');
    assert.deepEqual(JSON.parse(await readFile(await file.path(),'utf8')).materials,[report.materials[2]]);
    await button('下载研究材料').click();
    await expect(page.getByRole('alert')).toContainText('本次没有下载');
    await expect(page.getByText('验证恢复点',{exact:false})).toHaveCount(0);
    await expect(memo).toHaveValue('未保存的想法');
    assert.equal(downloads,2);
  }finally{await browser.close();await web.stop();}
});

test('research restores only session-local search context, checked references and the open topic',async()=>{
  const topic={id:'saved',question:'为什么保存检查点',pins:[],memo:'核对专题',version:1,tracking:true,unread:0,createdAt:stamp,updatedAt:stamp};
  let searches=0;
  const web=await startWebServer(fakeApi((url,res,req)=>{
    if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'fixture'};
    if(url.pathname===root+'/research'){
      if(req.method==='POST'){searches++;return {items:[hit],model:'absent',total:1,indexed:0};}
      return {questions:[{...topic,pinCount:0}],recent:[],local:false,answers:true};
    }
    if(url.pathname===base+'/saved')return {question:topic,pinned:[],inbox:[]};
    if(url.pathname==='/api/admin/audit')return {rows:[],page:1};
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();await visit(page,web.origin+'/admin/reader/research');
    const input=page.getByRole('searchbox',{name:'研究问题'}),pick=page.getByRole('checkbox',{name:'选用材料 1'});
    await input.fill('私有检索样例');await input.press('Enter');await pick.uncheck();
    await page.getByLabel('材料排序').selectOption('date');
    await page.getByRole('button',{name:/为什么保存检查点/}).click();
    await expect(page.getByRole('button',{name:'已收录 0'})).toHaveAttribute('aria-pressed','true');
    await expect(input).toHaveValue('私有检索样例');
    await page.getByRole('link',{name:'审计记录'}).click();
    await expect(page.getByRole('heading',{name:'审计记录'})).toBeVisible();
    assert.ok(!(await page.content()).includes('私有检索样例'));
    await page.goBack();
    await expect(page.getByRole('button',{name:'已收录 0'})).toHaveAttribute('aria-pressed','true');
    await page.getByRole('button',{name:'检索结果'}).click();
    await expect(input).toHaveValue('私有检索样例');await expect(pick).toBeVisible();await expect(pick).not.toBeChecked();
    await expect(page.getByLabel('材料排序')).toHaveValue('date');
    assert.equal(searches,2);
    assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,history.state,location.href]).includes('私有检索样例')),false);
    await page.reload();await expect(input).toHaveValue("");assert.equal(searches,2);
  }finally{await browser.close();await web.stop();}
});

test('private research keeps citations across tabs, resolves stale drafts and clears content when the session ends',async()=>{
  let authenticated=true,stored:ResearchQuestion|null=null;
  const workspace=()=>({question:stored,pinned:stored!.pins.map(()=>hit),inbox:stored!.unread?[hit]:[]});
  let searches=0,answers=0,pinWrites=0,topicReads=0;
  const firstAnswer=Promise.withResolvers<void>(),restorePin=Promise.withResolvers<void>(),checkTopic=Promise.withResolvers<void>();
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(!url.pathname.startsWith('/api/admin/'))return;
    if(!authenticated){res.statusCode=401;return {detail:'请重新登录'};}
    if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'test'};
    if(req.method==='GET'){
      if(url.pathname===root+'/research')return {questions:[],recent:[],local:false,answers:true};
      if(url.pathname===base+'/topic'){topicReads++;if(pinWrites===3)await checkTopic.promise;return workspace();}
      if(url.pathname===base+'/topic/notes.md'){
        res.setHeader('content-type','text/markdown');res.end(stored!.memo);return;
      }
      if(url.pathname===base)return {items:stored?[{...stored,pinCount:stored.pins.length}]:[]};
      return;
    }
    assert.equal(req.headers['x-csrf-token'],'test');
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);
    if(url.pathname===root+'/research'){
      searches++;
      return {items:body.question==='no results'?[]:[hit],model:'absent',indexed:0,total:1};
    }
    if(url.pathname===root+'/research/answer'){
      answers++;
      if(answers===1){
        await firstAnswer.promise;
        return {claims:[{source:1,quote:hit.text,answer:"已停止的回答"}]};
      }
      assert.deepEqual(body.refs,[{key:hit.key,part:hit.part,fingerprint:hit.fingerprint}]);
      return {claims:[{source:1,quote:hit.text,answer:'每步记录一个检查点。'}]};
    }
    if(url.pathname===base){
      stored={id:'topic',question:body.question,memo:'',pins:[],version:1,tracking:true,createdAt:stamp,updatedAt:stamp,unread:1};
      return workspace();
    }
    if(url.pathname===base+'/topic'){
      if(body.memo==='草稿'&&body.expectedVersion===stored!.version){
        stored!.version++;stored!.memo='另一窗口的记录';res.statusCode=409;return {detail:'专题已在其他窗口更新'};
      }
      assert.equal(body.expectedVersion,stored!.version);
      if(body.pins&&++pinWrites===3){await restorePin.promise;stored!.version++;res.statusCode=409;return {detail:'专题已变化'};}
      if(body.pins)stored!.pins=body.pins as ResearchRef[];
      if(body.memo)stored!.memo=body.memo;
      if(body.read)stored!.unread=0;
      if(typeof body.tracking==='boolean')stored!.tracking=body.tracking;
      stored!.version++;return workspace();
    }
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1280,height:820}});
    const button=(name:string)=>page.getByRole('button',{name,exact:true});
    await visit(page,web.origin+'/admin/reader/research');
    assert.equal(searches,0);
    const question=page.getByRole('searchbox',{name:'研究问题'});
    await question.fill('怎么记录检查点');await question.press('Enter');
    await expect(page.getByRole('article').getByRole('link')).toHaveAttribute('href','/admin/reader/snapshots/archive-one#research-block-2');
    await expect(page.getByRole('article')).toContainText('工程实践 · 早期作者');
    await expect(page.getByRole('article')).toContainText('文章原文');
    await expect(page.getByRole('article')).not.toContainText(/修订|归档于/);
    await expect(page.getByRole('option',{name:'文章与译文'})).toHaveCount(1);
    assert.equal(answers,0);
    await button('根据所选材料回答').click();
    await expect.poll(()=>answers).toBe(1);
    await button('停止等待').click();
    await expect(page.getByText(/已停止等待/)).toBeVisible();
    await expect(page.getByRole('checkbox',{name:'选用材料 1'})).toBeChecked();
    await button('根据所选材料回答').click();await button('查看材料 1').click();
    await expect(page.getByRole('article')).toBeFocused();
    await page.getByRole('checkbox',{name:'选用材料 1'}).uncheck();
    await expect(button('根据所选材料回答')).toBeDisabled();await expect(button('查看材料 1')).toHaveCount(0);
    firstAnswer.resolve();
    await expect(page.getByText(/已停止的回答/)).toHaveCount(0);
    assert.equal(answers,2);
    await button('保存为专题').click();await button('收进专题').click();
    await button('已收录 1').click();
    await expect(page.getByRole('article')).toContainText(hit.text);
    await button('新线索 1').click();await button('将这 1 条标为已阅').click();
    await expect(page.getByText('没有待阅线索。')).toBeVisible();
    await button('检索结果').click();await expect(page.getByRole('article')).toContainText(hit.text);
    assert.equal(searches,1);
    const memo=page.getByRole('textbox',{name:'专题笔记'});
    await memo.fill('草稿');
    stored!.unread=1;
    await button('刷新列表').click();
    await page.getByRole('button',{name:/怎么记录检查点.*1 条新线索/}).click();
    await expect(button('将这 1 条标为已阅')).toBeVisible();
    await expect(memo).toHaveValue('草稿');
    await button('已收录 1').click();await button('移出专题').click();
    await expect(button('已收录 0')).toBeVisible();
    await button('暂停跟踪').click();
    const controls=page.getByRole('status',{name:'操作提示'}).locator('button, a');
    const removed=await toastIcon(page,'已移出专题').innerHTML();
    await button('撤销').click();
    await expect(toastIcon(page,'正在恢复摘录…')).toBeVisible();await expect(controls).toHaveCount(0);
    restorePin.resolve();await expect(button('核对专题')).toBeVisible();
    assert.notEqual(await toastIcon(page,'摘录恢复结果未确认').innerHTML(),removed);
    const beforeCheck=topicReads;
    await button('核对专题').click();
    await expect(toastIcon(page,'正在核对专题…')).toBeVisible();await expect(controls).toHaveCount(0);
    checkTopic.resolve();await expect(button('恢复摘录')).toBeVisible();
    const review=await toastIcon(page,'已载入最新专题').innerHTML();
    assert.equal(topicReads,beforeCheck+1);assert.equal(pinWrites,3);await expect(memo).toHaveValue('草稿');
    await button('恢复摘录').click();await expect(button('已收录 1')).toBeVisible();assert.equal(pinWrites,4);
    const restored=await toastIcon(page,'摘录已恢复').innerHTML();
    assert.notEqual(restored,removed);assert.notEqual(restored,review);
    await expect(button('恢复跟踪')).toBeVisible();await expect(memo).toHaveValue('草稿');
    await button('保存专题笔记').click();await expect(page.getByRole('alert')).toContainText('其他窗口');
    await expect(button('保存专题笔记')).toBeDisabled();
    await button('刷新列表').click();await expect(button('刷新列表')).toBeEnabled();
    await expect(page.getByText(/专题列表已更新/)).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('其他窗口');await expect(memo).toHaveValue('草稿');
    await button('重新载入核对').click();await expect(page.getByText('另一窗口的记录')).toBeVisible();
    await expect(memo).toHaveValue('草稿');await memo.fill('**核对后保存**');
    await button('保存专题笔记').click();await expect(page.getByRole('status',{name:'操作提示'}).getByText('专题笔记已保存')).toBeVisible();
    const download=page.waitForEvent('download');await button('导出已存内容').click();
    assert.equal((await download).suggestedFilename(),'research-topic.md');
    await button('预览').click();await expect(page.locator('strong').filter({hasText:'核对后保存'})).toBeVisible();
    await question.fill('no results');await question.press('Enter');
    await expect(page.getByText(/没有找到相关材料/)).toBeVisible();
    authenticated=false;await button('刷新列表').click();
    await expect(page.getByRole('searchbox',{name:'研究问题'})).toHaveCount(0);
    await expect(page.getByText('核对后保存')).toHaveCount(0);
  }finally{checkTopic.resolve();restorePin.resolve();firstAnswer.resolve();await browser.close();await web.stop();}
});

test('only the owner can continue from an article title or selection into scoped private research',async()=>{
  const source=itemDetail({id:'study',title:'A study of long tasks',bodyHtml:'<p>Check the original observation.</p>'});
  const queries:unknown[]=[];
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==='/api/site/items/study')return source;
    if(!url.pathname.startsWith('/api/admin/'))return;
    if(!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
    if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'fixture'};
    if(url.pathname===root+'/articles/study')return {state:{starred:false,status:'to-read',version:0},note:{text:'',version:0}};
    if(url.pathname===root+'/articles/study/annotations')return {items:[]};
    if(url.pathname!==root+'/research')return;
    if(req.method==='GET')return {questions:[],recent:[{articleId:source.id,title:source.title,source:'Fixture',discoveredAt:stamp}],local:true,answers:false};
    assert.equal(req.headers['x-csrf-token'],'fixture');
    let raw='';for await(const chunk of req)raw+=chunk;
    queries.push(JSON.parse(raw));
    return {items:[hit],model:'local',indexed:1,total:1};
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1280,height:820}});
    const article=web.origin+'/items/study',notes=page.getByRole('link',{name:'查找相关笔记'});
    await visit(page,article);await expect(notes).toHaveCount(0);assert.deepEqual(queries,[]);
    await page.context().addCookies([{name:'testowner',value:'1',url:web.origin}]);
    await visit(page,article);await expect(notes).toBeVisible();
    await expect(page.getByRole('region',{name:'站主私人阅读'})).not.toContainText(/归档版本|历史版本/);
    await notes.click();
    await expect(page.getByRole('searchbox',{name:'研究问题'})).toHaveValue(source.title);
    await expect(page.getByRole('combobox',{name:'检索范围'})).toHaveValue('notes');
    await expect.poll(()=>queries).toEqual([{question:source.title,scope:'notes'}]);
    await visit(page,article);await expect(notes).toBeVisible();
    await page.getByRole('region',{name:'文章正文'}).locator('p').evaluate(p=>getSelection()!.selectAllChildren(p));
    const toolbar=page.getByRole('group',{name:'选中文字操作'});
    await toolbar.getByRole('button',{name:'更多操作',exact:true}).click();
    await toolbar.getByRole('menuitem',{name:'相似段落',exact:true}).click();
    await expect.poll(()=>queries[1]).toEqual({question:'Check the original observation.',scope:'articles',excludeArticle:'study'});
    assert.equal(page.url(),web.origin+'/admin/reader/research?article=study');
    await expect(page.getByRole('article')).toContainText(hit.text);
    await page.reload();await expect(page.getByRole('searchbox',{name:'研究问题'})).toHaveValue(source.title);
    assert.equal(queries.length,2);
  }finally{await browser.close();await web.stop();}
});
