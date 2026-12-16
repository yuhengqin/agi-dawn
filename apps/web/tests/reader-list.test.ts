import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, webkit, expect } from "./browser.ts";
import { fakeApi, feedItem, itemDetail, readerPage, startWebServer, visit, type WebServer } from "./web-server.ts";
import type { Page } from "@playwright/test";

for(const engine of [chromium,webkit])test(`pagination shortcuts only act while a pagination link has focus (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const articles=Array.from({length:300},(_,i)=>feedItem({id:'shortcut-'+i,title:'Shortcut article '+i}));
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage(articles,url);
      if(url.pathname==='/api/site/engagement')return {items:(url.searchParams.get('ids')??'').split(',').map(id=>({id,views:0,likes:0,liked:false}))};
      if(url.pathname==='/api/site/categories'||url.pathname==='/api/site/sources')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    await visit(page,web.origin+'/?page=2');
    const nav=page.getByRole('navigation',{name:'文章分页',exact:true});
    for(const key of ['h','l','ArrowLeft','ArrowRight']){
      await page.getByRole('link',{name:'Shortcut article 25',exact:true}).press(key);
      await page.waitForLoadState('networkidle');
      await expect(page).toHaveURL(web.origin+'/?page=2');
      await expect(nav.locator('[aria-current="page"]')).toHaveText('2');
    }
    for(const control of [page.getByRole('searchbox',{name:'搜索文章'}),page.getByRole('spinbutton',{name:'跳转页码'})]){
      await control.press('ArrowLeft');await control.press('ArrowRight');
      await page.waitForLoadState('networkidle');
      await expect(page).toHaveURL(web.origin+'/?page=2');
    }
    await nav.getByRole('link',{name:'第 2 页',exact:true}).focus();
    for(const [key,to] of [['l',3],['h',2],['ArrowRight',3],['ArrowLeft',2]] as const){
      await page.keyboard.press(key);
      await expect(nav.locator('[aria-current="page"]')).toHaveText(String(to));
      await expect(page).toHaveURL(web.origin+`/?page=${to}`);
      await expect(nav.getByRole('link',{name:`第 ${to} 页`,exact:true})).toBeFocused();
    }
    await nav.getByRole('link',{name:'第 2 页',exact:true}).press('Control+ArrowRight');
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL(web.origin+'/?page=2');
    await nav.getByRole('link',{name:'上一页',exact:true}).press('h');
    await expect(nav.locator('[aria-current="page"]')).toHaveText('1');
    await expect(nav.getByRole('link',{name:'第 1 页',exact:true})).toBeFocused();
    await page.keyboard.press('h');
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL(web.origin+'/');
    await page.keyboard.press('l');
    await expect(nav.locator('[aria-current="page"]')).toHaveText('2');
    await nav.getByRole('link',{name:'第 12 页',exact:true}).press('Enter');
    await expect(nav.locator('[aria-current="page"]')).toHaveText('12');
    await nav.getByRole('link',{name:'第 12 页',exact:true}).press('l');
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL(web.origin+'/?page=12');
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`numbered pagination counts, jumps and switches page size without losing filters (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const articles=Array.from({length:165},(_,i)=>feedItem({id:'paged-'+i,title:'Paged article '+i}));
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles'){
        const q=url.searchParams.get('q');
        const items=q==='missing'?[]:q==='single'?articles.slice(0,10):q==='nine'||q==='ten'||q==='many'?Array.from({length:q==='nine'?225:q==='ten'?250:1000},(_,i)=>feedItem({id:'paged-'+i,title:'Paged article '+i})):articles;
        return readerPage(items,url);
      }
      if(url.pathname==='/api/site/engagement')return {items:(url.searchParams.get('ids')??'').split(',').map(id=>({id,views:0,likes:0,liked:false}))};
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI 编程'}]};
      if(url.pathname==='/api/site/sources')return {items:[{id:'source',name:'Source',url:null,description:null,articles:165,fulltext:false,latestAt:null}]};
      if(url.pathname==='/api/site/topics')return {topics:[{slug:'mcp',name:'MCP',group:'field',definition:'',brand:null,total:165,recent:1,indexable:true,latest:null}]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const filters='q=tools&category=coding&topic=mcp&sourceId=source&from=2026-10-01&to=2026-10-28';
    await visit(page,web.origin+'/?'+filters);
    await expect(page.getByRole('status',{name:'文章分页信息'})).toContainText('共 165 篇');
    await expect(page.locator('main ol article')).toHaveCount(25);
    const nav=page.getByRole('navigation',{name:'文章分页',exact:true});
    for(let number=1;number<=7;number++)await expect(nav.getByRole('link',{name:`第 ${number} 页`,exact:true})).toBeVisible();
    const controls=page.getByRole('group',{name:'文章分页控制',exact:true});
    await expect(controls.getByRole('combobox',{name:'每页篇数',exact:true})).toBeVisible();
    await expect(controls.getByRole('spinbutton',{name:'跳转页码',exact:true})).toHaveCount(0);
    await expect(controls.getByRole('button',{name:'跳转',exact:true})).toHaveCount(0);
    for(const width of [320,390]){
      await page.setViewportSize({width,height:800});await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
      for(let number=1;number<=7;number++)await expect(nav.getByRole('link',{name:`第 ${number} 页`,exact:true})).toBeVisible();
      await nav.getByRole('link',{name:'第 7 页',exact:true}).click({trial:true});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    }
    await page.setViewportSize({width:1440,height:900});
    await nav.getByRole('link',{name:'第 3 页',exact:true}).click();
    await expect(page).toHaveURL(/page=3/);await expect(page.getByRole('link',{name:'Paged article 50',exact:true})).toBeVisible();
    await expect(nav.locator('[aria-current="page"]')).toHaveText('3');await expect(page).toHaveTitle(/第 3 页/);
    for(const [key,value] of new URLSearchParams(filters))assert.equal(new URL(page.url()).searchParams.get(key),value);
    await nav.getByRole('link',{name:'第 7 页',exact:true}).click();
    await expect(page).toHaveURL(/page=7/);await expect(page.locator('main ol article')).toHaveCount(15);
    await expect(nav.getByRole('link',{name:'下一页',exact:true})).toHaveCount(0);
    await page.getByRole('combobox',{name:'每页篇数',exact:true}).selectOption('50');
    await expect(page).toHaveURL(/limit=50/);assert(!new URL(page.url()).searchParams.has('page'));
    await expect(page.locator('main ol article')).toHaveCount(50);await expect(page.getByRole('link',{name:'Paged article 0',exact:true})).toBeVisible();
    await page.reload();await expect(page.getByRole('combobox',{name:'每页篇数',exact:true})).toHaveValue('50');
    await nav.getByRole('link',{name:'下一页',exact:true}).click();await expect(page).toHaveURL(/page=2/);
    await page.getByLabel('来源',{exact:true}).selectOption('');await expect(page).not.toHaveURL(/sourceId=/);
    assert(!new URL(page.url()).searchParams.has('page'));assert.equal(new URL(page.url()).searchParams.get('limit'),'50');
    await page.goBack();await expect(page).toHaveURL(/page=2/);await expect(page.getByRole('link',{name:'Paged article 50',exact:true})).toBeVisible();
    await page.getByRole('combobox',{name:'每页篇数',exact:true}).selectOption('100');await expect(page).toHaveURL(/limit=100/);
    await expect(page.locator('main ol article')).toHaveCount(100);
    await visit(page,web.origin+'/?'+filters+'&page=999&limit=50');
    await expect(page).toHaveURL(/page=4&limit=50/);await expect(page.locator('main ol article')).toHaveCount(15);
    await visit(page,web.origin+'/?'+filters+'&page=0&limit=50');
    await expect(page).toHaveURL(web.origin+'/?'+filters+'&limit=50');
    await visit(page,web.origin+'/?'+filters+'&page=1&limit=50');
    await expect(page).toHaveURL(web.origin+'/?'+filters+'&limit=50');
    await visit(page,web.origin+'/?q=missing&page=999&limit=100');
    await expect(page).toHaveURL(web.origin+'/?q=missing&limit=100');
    await expect(page.getByRole('status',{name:'文章分页信息'})).toContainText('共 0 篇');await expect(nav).toHaveCount(0);
    await expect(controls).toHaveCount(0);
    await visit(page,web.origin+'/?q=single&limit=100');
    await expect(page.locator('main ol article')).toHaveCount(10);await expect(nav).toHaveCount(0);
    await controls.getByRole('combobox',{name:'每页篇数',exact:true}).selectOption('25');await expect(page).toHaveURL(/limit=25/);
    assert.equal(new URL(page.url()).searchParams.get('q'),'single');
    for(const number of [1,9]){
      await visit(page,web.origin+`/?q=nine&page=${number}`);
      for(let target=1;target<=9;target++)await expect(nav.getByRole('link',{name:`第 ${target} 页`,exact:true})).toBeVisible();
      await expect(controls.getByRole('spinbutton',{name:'跳转页码',exact:true})).toHaveCount(0);
      await expect(controls.getByRole('button',{name:'跳转',exact:true})).toHaveCount(0);
    }
    for(const [q,totalPages,positions] of [['ten',10,[1,5,10]],['many',40,[1,20,40]]] as const){
      for(const number of positions){
        await visit(page,web.origin+`/?q=${q}&page=${number}`);
        await expect(nav.getByRole('link',{name:'第 1 页',exact:true})).toBeVisible();
        await expect(nav.getByRole('link',{name:`第 ${totalPages} 页`,exact:true})).toBeVisible();
        await expect(nav.locator('[aria-current="page"]')).toHaveText(String(number));
        await expect(controls.getByRole('spinbutton',{name:'跳转页码',exact:true})).toBeVisible();
        await expect(controls.getByRole('button',{name:'跳转',exact:true})).toBeVisible();
        if(number===20){
          for(const neighbor of [18,19,21,22])await expect(nav.getByRole('link',{name:`第 ${neighbor} 页`,exact:true})).toBeVisible();
          await nav.getByRole('link',{name:'向前跳转至第 15 页',exact:true}).click();
          await expect(nav.locator('[aria-current="page"]')).toHaveText('15');
          await nav.getByRole('link',{name:'向后跳转至第 20 页',exact:true}).click();
          await expect(nav.locator('[aria-current="page"]')).toHaveText('20');
          await page.keyboard.press('ArrowRight');
          await expect(nav.locator('[aria-current="page"]')).toHaveText('21');
          await page.keyboard.press('ArrowLeft');
          await expect(nav.locator('[aria-current="page"]')).toHaveText('20');
        }
      }
    }
    const manyFilters=filters.replace('q=tools','q=many');
    await visit(page,web.origin+'/?'+manyFilters);
    const jump=controls.getByRole('spinbutton',{name:'跳转页码',exact:true});
    await jump.fill('20');await controls.getByRole('combobox',{name:'每页篇数',exact:true}).focus();
    await expect(page).toHaveURL(web.origin+'/?'+manyFilters);
    await expect(nav.locator('[aria-current="page"]')).toHaveText('1');await expect(jump).toHaveValue('20');
    await jump.press('Enter');await expect(page).toHaveURL(/page=20/);
    await expect(page.getByRole('link',{name:'Paged article 475',exact:true})).toBeVisible();
    await jump.fill('40');await controls.getByRole('button',{name:'跳转',exact:true}).click();
    await expect(page).toHaveURL(/page=40/);await expect(page.getByRole('link',{name:'Paged article 975',exact:true})).toBeVisible();
    for(const [key,value] of new URLSearchParams(manyFilters))assert.equal(new URL(page.url()).searchParams.get(key),value);
    await controls.getByRole('combobox',{name:'每页篇数',exact:true}).selectOption('100');
    await expect(page).toHaveURL(/limit=100/);await expect(jump).toHaveValue('1');
    await expect(nav.getByRole('link',{name:'第 10 页',exact:true})).toBeVisible();
    const plain=await browser.newPage({javaScriptEnabled:false,viewport:{width:390,height:844}});
    await plain.goto(web.origin+'/?'+manyFilters);
    await plain.getByRole('combobox',{name:'每页篇数',exact:true}).selectOption('50');await plain.getByRole('button',{name:'应用数量',exact:true}).click();
    await expect(plain).toHaveURL(/limit=50/);await expect(plain.locator('main ol article')).toHaveCount(50);
    await plain.getByRole('spinbutton',{name:'跳转页码',exact:true}).fill('3');await plain.getByRole('button',{name:'跳转',exact:true}).click();
    await expect(plain).toHaveURL(/page=3/);await expect(plain.getByRole('link',{name:'Paged article 100',exact:true})).toBeVisible();
    for(const [key,value] of new URLSearchParams(manyFilters))assert.equal(new URL(plain.url()).searchParams.get(key),value);
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`empty date results recover without losing filters and use the latest matching Beijing date (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;const reads:URL[]=[];
  const latest=feedItem({id:'latest-matching',title:'Latest matching article',publishedAt:null,discoveredAt:'2026-11-02T16:30:00Z',timelineAt:'2026-11-02T16:30:00Z'});
  const filters={q:'tools',category:'coding',topic:'mcp',sourceId:'source',limit:'100'};
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles'){
        reads.push(url);
        const matches=Object.entries(filters).filter(([key])=>key!=='limit').every(([key,value])=>url.searchParams.get(key)===value);
        const dated=url.searchParams.has('from')||url.searchParams.has('to');
        return readerPage(matches&&(!dated||url.searchParams.get('from')==='2026-11-03'&&url.searchParams.get('to')==='2026-11-03')?[latest]:[],url);
      }
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI 编程'}]};
      if(url.pathname==='/api/site/sources')return {items:[{id:'source',name:'Source',url:null,description:null,articles:1,fulltext:false,latestAt:null}]};
      if(url.pathname==='/api/site/topics')return {topics:[{slug:'mcp',name:'MCP',group:'field',definition:'',brand:null,total:1,recent:1,indexable:true,latest:null}]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900},timezoneId:'America/Los_Angeles'});
    const selected=new URLSearchParams({...filters,from:'2026-11-04'}),origin=web.origin;
    await visit(page,origin+'/?'+selected);
    await expect(page.getByRole('heading',{name:'2026-11-04 起暂无文章',exact:true})).toBeVisible();
    await expect(page.getByRole('group',{name:'文章分页控制',exact:true})).toHaveCount(0);
    const clear=page.getByRole('link',{name:'不限日期，查看文章',exact:true});
    const recent=page.getByRole('link',{name:'查看 2026-11-03 的文章',exact:true});
    await expect(clear).toBeVisible();await expect(recent).toBeVisible();
    assert.equal(reads.length,2);
    assert.deepEqual(Object.fromEntries(reads[1]!.searchParams),{...filters,limit:'25'});
    await clear.click();await expect(page.getByRole('link',{name:latest.title,exact:true})).toBeVisible();
    assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),filters);
    await expect(page.getByRole('combobox',{name:'每页篇数',exact:true})).toHaveValue('100');assert.equal(reads.length,3);
    await page.goBack();await expect(page).toHaveURL(origin+'/?'+selected);
    await recent.focus();await recent.press('Enter');await expect(page.getByRole('link',{name:latest.title,exact:true})).toBeVisible();
    assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),{...filters,from:'2026-11-03',to:'2026-11-03'});
    const dateTrigger=page.locator('summary').filter({hasText:'2026-11-03 — 2026-11-03'});await expect(dateTrigger).toBeVisible();
    await page.goBack();await expect(page).toHaveURL(origin+'/?'+selected);
    const choose=page.getByRole('button',{name:'重新选择日期',exact:true});await choose.focus();await choose.press('Enter');
    const trigger=page.locator('summary').filter({hasText:'2026-11-04 起'});
    await expect(trigger).toBeFocused();await expect(page.getByLabel('起始日期',{exact:true})).toHaveValue('2026-11-04');
    await page.getByLabel('起始日期',{exact:true}).fill('2026-10-01');await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
    await choose.click();await expect(page.getByLabel('起始日期',{exact:true})).toHaveValue('2026-11-04');await page.keyboard.press('Escape');
    await page.setViewportSize({width:1100,height:800});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    const plain=await browser.newPage({javaScriptEnabled:false,viewport:{width:1440,height:900}});
    const response=await plain.goto(origin+'/?'+selected);assert.match(response!.headers()['cache-control']??'',/no-store/);
    await plain.getByRole('link',{name:'查看 2026-11-03 的文章',exact:true}).click();await expect(plain.getByRole('link',{name:latest.title,exact:true})).toBeVisible();
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`empty date results distinguish ranges and omit unavailable date suggestions (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;let failSuggestion=false;const reads:URL[]=[];
  try{
    web=await startWebServer(fakeApi((url,res)=>{
      if(url.pathname==='/api/site/articles'){
        reads.push(url);if(failSuggestion&&!url.searchParams.has('from')&&!url.searchParams.has('to')){res.statusCode=503;return {code:'unavailable'};}
        return readerPage([],url);
      }
      if(['/api/site/categories','/api/site/sources'].includes(url.pathname))return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    for(const [dates,heading] of [
      ['from=2026-11-04','2026-11-04 起暂无文章'],['to=2026-11-04','截至 2026-11-04 暂无文章'],
      ['from=2026-11-04&to=2026-11-04','2026-11-04 暂无文章'],['from=2026-11-01&to=2026-11-04','2026-11-01 至 2026-11-04 暂无文章'],
    ]){
      await visit(page,web.origin+'/?q=missing&'+dates);
      await expect(page.getByRole('heading',{name:heading,exact:true})).toBeVisible();
      await expect(page.getByRole('link',{name:'不限日期，查看文章',exact:true})).toBeVisible();
      await expect(page.getByRole('link',{name:/^查看 .* 的文章$/})).toHaveCount(0);
      await expect(page.getByRole('group',{name:'文章分页控制',exact:true})).toHaveCount(0);
    }
    const before=reads.length;await visit(page,web.origin+'/?q=missing');assert.equal(reads.length,before+1);
    await expect(page.getByRole('link',{name:'不限日期，查看文章',exact:true})).toHaveCount(0);
    failSuggestion=true;
    await visit(page,web.origin+'/?from=2026-11-04');
    await expect(page.getByRole('link',{name:'不限日期，查看文章',exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:/^查看 .* 的文章$/})).toHaveCount(0);
    await expect(page.getByRole('heading',{name:'2026-11-04 起暂无文章',exact:true})).toBeVisible();
  }finally{await browser.close();await web?.stop();}
});

// Router initialization can precede React attaching the search handlers. The theme button
// appears after that commit. Tests of pre-hydration drafts load the raw document separately.
async function visitInteractiveFeed(page:Page,url:string){
  await visit(page,url);
  await expect(page.getByRole('button',{name:'主题切换',exact:true})).toBeVisible();
}

for(const engine of [chromium,webkit])test(`reader search debounces, respects composition and clears only its query (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,slow=false;const searches:string[]=[];
  try{
    web=await startWebServer(fakeApi(async url=>{
      if(url.pathname==='/api/site/articles'){searches.push(url.searchParams.get('q')??'');if(slow)await new Promise(resolve=>setTimeout(resolve,700));return readerPage(Array.from({length:26},(_,i)=>feedItem({id:'search-'+i,title:'Search result '+i})),url);}
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI 编程'}]};
      if(url.pathname==='/api/site/sources')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));
    const page=await browser.newPage();await visitInteractiveFeed(page,web.origin+'/?category=coding&page=2');const input=page.getByRole('searchbox');
    await expect(page.getByRole('button',{name:'搜索',exact:true})).toBeEnabled();
    await input.fill('MCP');await expect(page).toHaveURL(/q=MCP/);await expect(input).toBeFocused();
    assert.equal(new URL(page.url()).searchParams.get('category'),'coding');assert(!new URL(page.url()).searchParams.has('page'));
    await input.dispatchEvent('compositionstart');await input.fill('智能');await page.waitForTimeout(450);assert.equal(new URL(page.url()).searchParams.get('q'),'MCP');
    await input.dispatchEvent('compositionend');await expect(page).toHaveURL(/q=%E6%99%BA%E8%83%BD/);
    await page.getByRole('button',{name:'清除搜索',exact:true}).click();await expect(page).not.toHaveURL(/q=/);await expect(input).toHaveValue('');
    assert.equal(new URL(page.url()).searchParams.get('category'),'coding');assert(searches.includes('智能'));
    await expect(page.getByLabel('当前筛选',{exact:true}).getByRole('link',{name:'移除类别：AI 编程',exact:true})).toBeVisible();
    slow=true;
    // Dispatch both actions in one turn so a loaded test host cannot consume the debounce window before the click.
    await page.evaluate(({input,link})=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'unfinished');
      input!.dispatchEvent(new Event('input',{bubbles:true}));(link as HTMLAnchorElement).click();
    },{input:await input.elementHandle(),link:await page.locator('aside').first().getByRole('link',{name:'全部类别',exact:true}).elementHandle()});
    await expect(page).toHaveURL(web.origin+'/?q=unfinished');
    await expect(input).toHaveValue('unfinished');assert(searches.includes('unfinished'));
    await page.goBack();await expect(input).toHaveValue('');
    await page.locator('aside').first().getByRole('link',{name:'全部类别',exact:true}).click();
    await expect(page).toHaveURL(web.origin+'/');
    await page.evaluate(()=>{
      const box=document.querySelector<HTMLInputElement>('input[type="search"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(box,'discarded');
      box.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector<HTMLButtonElement>('button[aria-label="清除搜索"]')!.click();
    });
    await expect(input).toHaveValue('');
    await page.locator('aside').first().getByRole('link',{name:'AI 编程',exact:true}).click();
    await expect(page).toHaveURL(web.origin+'/?category=coding');
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`reader results delay search feedback and preserve input and old articles (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,release=()=>{},begun=()=>{},heldQuery:string|undefined;
  let pending=Promise.resolve(),started=Promise.resolve();
  const gate=(query:string)=>{heldQuery=query;pending=new Promise<void>(resolve=>release=resolve);started=new Promise<void>(resolve=>begun=resolve);};
  try{
    web=await startWebServer(fakeApi(async url=>{
      if(url.pathname==='/api/site/articles'){
        const query=url.searchParams.get('q')??'';
        if(query===heldQuery){heldQuery=undefined;begun();await pending;}
        return readerPage(query==='新输入'?[]:query?[feedItem({id:query,title:query+' result'})]:[
          feedItem({id:'original',title:'Original article'}),feedItem({id:'another',title:'Another article'}),
        ],url);
      }
      if(['/api/site/sources','/api/site/categories'].includes(url.pathname))return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    await page.clock.install({time:new Date('2026-11-08T08:00:00Z')});await visitInteractiveFeed(page,web.origin+'/');
    await page.clock.pauseAt(new Date('2026-11-08T10:00:00Z'));
    const input=page.getByRole('searchbox'),status=page.getByRole('status',{name:'文章分页信息',exact:true});
    await expect(status).toContainText('共 2 篇');
    await page.getByRole('search').getByRole('status').evaluate(element=>{
      const messages:string[]=[];Object.assign(window,{searchStatusMessages:messages});
      new MutationObserver(()=>messages.push(element.textContent??'')).observe(element,{childList:true,characterData:true,subtree:true});
    });

    gate('quick');await input.fill('quick');await input.press('Enter');await started;
    await page.clock.runFor(100);await expect(status).toContainText('共 2 篇');release();
    await expect(page).toHaveURL(/q=quick/);await expect(status).toContainText('共 1 篇');
    await page.clock.runFor(500);
    assert(!(await page.evaluate(()=>(window as typeof window&{searchStatusMessages:string[]}).searchStatusMessages)).some(message=>message.includes('正在搜索')));

    gate('slow');await input.fill('slow');await input.press('Enter');await started;
    await page.clock.runFor(100);await expect(status).toContainText('共 1 篇');
    await page.clock.runFor(250);await expect(page.getByRole('search').getByRole('status')).toHaveText('正在搜索“slow”…');
    await expect(page.getByRole('link',{name:'quick result',exact:true})).toBeVisible();
    await expect(status).toContainText('共 1 篇');
    await expect(input).toBeEnabled();await expect(input).toBeFocused();
    await expect(page.getByRole('button',{name:'清除搜索',exact:true})).toBeEnabled();
    await input.dispatchEvent('compositionstart');await input.fill('新输入');release();
    await expect(page).toHaveURL(/q=slow/);await expect(status).toContainText('共 1 篇');await expect(input).toHaveValue('新输入');
    await input.dispatchEvent('compositionend');await page.clock.runFor(300);
    await expect(status).toHaveText('共 0 篇');await expect(page.getByRole('heading',{name:'没有符合条件的文章',exact:true})).toBeVisible();

    gate('stale');await input.fill('stale');await input.press('Enter');await started;
    await page.clock.runFor(350);await expect(page.getByRole('search').getByRole('status')).toHaveText('正在搜索“stale”…');
    await page.getByRole('button',{name:'清除搜索',exact:true}).click();
    await expect(page).toHaveURL(web.origin+'/');await expect(status).toContainText('共 2 篇');await expect(input).toHaveValue('');
    release();await page.clock.runFor(500);await expect(status).toContainText('共 2 篇');
    await expect(page.getByRole('link',{name:'Original article',exact:true})).toBeVisible();
  }finally{release();await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`reader filters compose pending searches, categories, topics, dates and page sizes (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,release=()=>{},finished=()=>{};
  let pending=Promise.resolve(),ended=Promise.resolve(),hold:((url:URL)=>boolean)|undefined;
  const gate=(matches:(url:URL)=>boolean)=>{hold=matches;pending=new Promise<void>(resolve=>release=resolve);ended=new Promise<void>(resolve=>finished=resolve);};
  const started=()=>expect.poll(()=>hold,{message:'等待指定的文章筛选请求'}).toBeUndefined();
  const base={category:'coding',topic:'mcp',from:'2026-10-01',to:'2026-10-28',limit:'50'};
  try{
    web=await startWebServer(fakeApi(async url=>{
      if(url.pathname==='/api/site/articles'){
        if(hold?.(url)){hold=undefined;await pending;finished();}
        return readerPage(Array.from({length:100},(_,i)=>feedItem({id:'pending-'+i,title:'Pending result '+i,source:{id:'first',name:'Source One'}})),url);
      }
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI 编程'}]};
      if(url.pathname==='/api/site/sources')return {items:['first','second'].map((id,i)=>({id,name:i?'Source Two':'Source One',url:null,description:null,articles:100,fulltext:false,latestAt:null}))};
      if(url.pathname==='/api/site/topics')return {topics:['mcp','agent'].map(slug=>({slug,name:slug==='mcp'?'MCP':'Agent',group:'field',definition:'',brand:null,total:100,recent:1,indexable:true,latest:null}))};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    await visitInteractiveFeed(page,web.origin+'/?'+new URLSearchParams({...base,sourceId:'first',q:'old',page:'2'}));
    const input=page.getByRole('searchbox'),source=page.getByRole('combobox',{name:'来源',exact:true});
    const query=()=>Object.fromEntries(new URL(page.url()).searchParams);
    const settled=async(expected:Record<string,string>)=>{
      await expect.poll(query).toEqual(expected);
      await expect(page.getByRole('status',{name:'文章分页信息',exact:true})).toContainText('共 100 篇');
      release();await ended;await expect.poll(query).toEqual(expected);
    };

    gate(url=>url.searchParams.get('q')==='Codex');
    await input.fill('Codex');await started();
    await source.selectOption('second');
    await settled({...base,sourceId:'second',q:'Codex'});await expect(input).toHaveValue('Codex');

    gate(url=>url.searchParams.get('sourceId')==='first');
    await source.selectOption('first');await started();
    await page.locator('aside').getByRole('link',{name:'全部类别',exact:true}).click();
    const uncategorized={topic:'mcp',from:'2026-10-01',to:'2026-10-28',limit:'50',sourceId:'first',q:'Codex'};
    await settled(uncategorized);

    gate(url=>url.searchParams.get('topic')==='agent');
    await page.getByRole('navigation',{name:'文章主题',exact:true}).getByRole('link',{name:'Agent',exact:true}).click();await started();
    await page.getByRole('link',{name:'移除来源：Source One',exact:true}).click();
    const topical={topic:'agent',from:'2026-10-01',to:'2026-10-28',limit:'50',q:'Codex'};
    await settled(topical);

    await page.locator('summary').filter({hasText:'2026-10-01'}).click();
    await page.getByLabel('起始日期',{exact:true}).fill('2026-10-03');
    gate(url=>url.searchParams.get('from')==='2026-10-03');
    await page.getByRole('button',{name:'应用日期',exact:true}).click();await started();
    await input.fill('updated');await input.press('Enter');
    const dated={topic:'agent',from:'2026-10-03',to:'2026-10-28',limit:'50',q:'updated'};
    await settled(dated);

    gate(url=>url.searchParams.get('q')==='latest');
    await input.fill('latest');await input.press('Enter');await started();
    await page.getByRole('combobox',{name:'每页篇数',exact:true}).selectOption('100');
    await settled({...dated,limit:'100',q:'latest'});

    gate(url=>url.searchParams.get('q')==='article-source');
    await input.fill('article-source');await input.press('Enter');await started();
    await page.locator('main article').first().getByRole('link',{name:'Source One',exact:true}).click();
    await settled({...dated,limit:'100',q:'article-source',sourceId:'first'});

    const date=page.getByRole('group',{name:'文章检索工具',exact:true}).locator('summary');
    await date.click();await page.getByLabel('起始日期',{exact:true}).fill('2026-10-05');
    gate(url=>url.searchParams.get('from')==='2026-10-05');
    await page.getByRole('button',{name:'应用日期',exact:true}).click();await started();
    await date.click();await expect(page.getByLabel('起始日期',{exact:true})).toHaveValue('2026-10-05');
    await page.getByLabel('结束日期',{exact:true}).fill('2026-10-29');
    await page.getByRole('button',{name:'应用日期',exact:true}).click();
    await settled({...dated,from:'2026-10-05',to:'2026-10-29',limit:'100',q:'article-source',sourceId:'first'});
  }finally{release();await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`date edits reopen with the requested range before its response (${engine.name()})`,async()=>{
  let release=()=>{},begun=()=>{};const pending=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>begun=resolve);
  const web=await startWebServer(fakeApi(async url=>{
    if(url.pathname==='/api/site/articles'){
      if(url.searchParams.get('from')==='2026-10-05'){begun();await pending;}
      return readerPage([feedItem({id:'date-pending',title:'Date result'})],url);
    }
    if(url.pathname==='/api/site/categories'||url.pathname==='/api/site/sources')return {items:[]};
    if(url.pathname==='/api/site/topics')return {topics:[]};
  })),browser=await engine.launch();
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});await visitInteractiveFeed(page,web.origin+'/?from=2026-10-03&to=2026-10-28');
    await page.getByRole('group',{name:'文章检索工具',exact:true}).locator('summary').click();
    await page.getByLabel('起始日期',{exact:true}).fill('2026-10-05');
    // Reopen in the same task so a delayed navigation render cannot win the race by chance.
    await page.getByRole('button',{name:'应用日期',exact:true}).evaluate(button=>{
      const trigger=button.closest('details')!.querySelector('summary')!;
      (button as HTMLButtonElement).form!.requestSubmit();trigger.click();
    });
    await started;await expect(page.getByLabel('起始日期',{exact:true})).toHaveValue('2026-10-05');
    release();await expect(page).toHaveURL(/from=2026-10-05/);
  }finally{release();await browser.close();await web.stop();}
});

for(const engine of [chromium,webkit])for(const immediate of [false,true])test(`reader search preserves text entered while a source request is finishing (${engine.name()}${immediate?', immediate input':''})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,release=()=>{},begun=()=>{},held=false;
  const pending=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>begun=resolve);
  try{
    web=await startWebServer(fakeApi(async url=>{
      if(url.pathname==='/api/site/articles'){
        if(url.searchParams.has('sourceId')&&!held){held=true;begun();await pending;}
        return readerPage([feedItem({id:'typing',title:'Typing result'})],url);
      }
      if(url.pathname==='/api/site/sources')return {items:[{id:'source',name:'Source',url:null,description:null,articles:1,fulltext:false,latestAt:null}]};
      if(url.pathname==='/api/site/categories')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));
    const page=await browser.newPage({viewport:{width:1280,height:800}});await visitInteractiveFeed(page,web.origin+'/?q=old&limit=50');
    const input=page.getByRole('searchbox');
    // Hold the debounce while the earlier response commits; composition must not be overwritten either.
    if(immediate){
      // Keep the actions in one task so a deferred navigation cannot render between them.
      await page.evaluate(()=>{
        const source=document.querySelector<HTMLSelectElement>('select[aria-label="来源"]')!,input=document.querySelector<HTMLInputElement>('input[aria-label="搜索文章"]')!;
        source.value='source';source.dispatchEvent(new Event('change',{bubbles:true}));
        input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''}));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'新输入');
        input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',data:'新输入',isComposing:true}));
      });await started;
    }else{
      await page.getByRole('combobox',{name:'来源',exact:true}).selectOption('source');await started;
      await input.dispatchEvent('compositionstart');await input.fill('新输入');
    }
    await expect(input).toHaveValue('新输入');release();
    await expect(page).toHaveURL(/sourceId=source/);await expect(page.getByRole('status',{name:'文章分页信息',exact:true})).toContainText('共 1 篇');
    await expect(input).toHaveValue('新输入');
    await input.dispatchEvent('compositionend');
    await expect.poll(()=>Object.fromEntries(new URL(page.url()).searchParams)).toEqual({q:'新输入',sourceId:'source',limit:'50'});
    await page.goBack();await expect(input).toHaveValue('old');await expect(page).not.toHaveURL(/sourceId=/);
  }finally{release();await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])for(const composing of [false,true])test(`reader search preserves ${composing?'composition':'typing'} started during history navigation (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,release=()=>{},begun=()=>{},hold=false;
  const pending=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>begun=resolve),searches:string[]=[];
  try{
    web=await startWebServer(fakeApi(async url=>{
      if(url.pathname==='/api/site/articles'){
        searches.push(url.searchParams.get('q')??'');
        if(hold&&!url.searchParams.has('sourceId')){hold=false;begun();await pending;}
        return readerPage([feedItem({id:'history-input',title:'History result'})],url);
      }
      if(url.pathname==='/api/site/sources')return {items:[{id:'source',name:'Source',url:null,description:null,articles:1,fulltext:false,latestAt:null}]};
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI 编程'}]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));
    const page=await browser.newPage({viewport:{width:1280,height:800},reducedMotion:'reduce'});
    await page.clock.install({time:new Date('2026-11-06T08:00:00Z')});
    await visitInteractiveFeed(page,web.origin+'/?q=old&category=coding&limit=50');
    const input=page.getByRole('searchbox'),source=page.getByRole('combobox',{name:'来源',exact:true}),status=page.getByRole('status',{name:'文章分页信息',exact:true});
    await source.selectOption('source');await expect(page).toHaveURL(/sourceId=source/);await expect(status).toContainText('共 1 篇');
    // Keep the response commit inside the debounce window without relying on host speed.
    await page.clock.pauseAt(new Date('2026-11-06T10:00:00Z'));
    hold=true;await page.evaluate(()=>history.back());await started;await page.clock.runFor(350);await expect(page.getByRole('search').getByRole('status')).toHaveText('正在搜索“old”…');
    if(composing)await input.dispatchEvent('compositionstart');
    const value=composing?'新输入':'newword';await input.fill(value);release();
    await expect(source).toHaveValue('');await expect(status).toContainText('共 1 篇');await expect(input).toHaveValue(value);
    if(composing){
      await page.clock.runFor(400);assert(!searches.includes(value));
      await input.dispatchEvent('compositionend');
    }
    await page.clock.runFor(400);
    await expect.poll(()=>Object.fromEntries(new URL(page.url()).searchParams)).toEqual({q:value,category:'coding',limit:'50'});
    await expect(status).toContainText('共 1 篇');

    // A draft entered before the next history navigation must still be discarded.
    await input.fill('discard-before-history');await page.evaluate(()=>history.forward());
    await expect(source).toHaveValue('source');await expect(status).toContainText('共 1 篇');await expect(input).toHaveValue('old');
    await page.clock.runFor(400);assert(!searches.includes('discard-before-history'));
    await expect.poll(()=>Object.fromEntries(new URL(page.url()).searchParams)).toEqual({q:'old',category:'coding',limit:'50',sourceId:'source'});
  }finally{release();await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`reader submits the source chosen before hydration once (${engine.name()})`,async()=>{
  let filteredReads=0;
  const web=await startWebServer(fakeApi(url=>{
    if(url.pathname==='/api/site/articles'){
      const filtered=url.searchParams.get('sourceId')==='source';
      if(filtered)filteredReads++;
      return readerPage([feedItem({id:'result',title:filtered?'Filtered result':'Initial result'})],url);
    }
    if(url.pathname==='/api/site/sources')return {items:[{id:'source',name:'Source',url:null,description:null,articles:1,fulltext:false,latestAt:null}]};
    if(url.pathname==='/api/site/categories')return {items:[]};
    if(url.pathname==='/api/site/topics')return {topics:[]};
  })),browser=await engine.launch();
  let release=()=>{};const scripts=new Promise<void>(resolve=>release=resolve);
  try{
    const page=await browser.newPage({viewport:{width:1280,height:800}});
    // A different client month must not replace the server-rendered controls during hydration.
    await page.clock.setFixedTime(new Date('2039-07-04T16:30:00Z'));
    await page.route('**/*.js',async route=>{await scripts;await route.continue();});
    await page.goto(web.origin+'/?q=old&limit=50',{waitUntil:'commit'});
    await page.getByRole('combobox',{name:'来源',exact:true}).selectOption('source');
    release();
    await expect(page.getByText('Filtered result',{exact:true})).toBeVisible();
    assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),{q:'old',limit:'50',sourceId:'source'});
    assert.equal(filteredReads,1);
    await page.locator('summary').filter({hasText:'不限日期'}).click();
    await expect(page.getByRole('button',{name:'2039年7月5日',exact:true})).toHaveAttribute('aria-current','date');
  }finally{release();await browser.close();await web.stop();}
});

for(const engine of [chromium,webkit])test(`reader search submits the text entered before the page hydrates (${engine.name()})`,async()=>{
  const web=await startWebServer(fakeApi(url=>{
    if(url.pathname==='/api/site/articles')return readerPage([feedItem({id:'result',title:'Search result'})],url);
    if(['/api/site/categories','/api/site/sources'].includes(url.pathname))return {items:[]};
    if(url.pathname==='/api/site/topics')return {topics:[]};
  })),browser=await engine.launch();
  let release=()=>{};const scripts=new Promise<void>(resolve=>release=resolve);
  try{
    const page=await browser.newPage({viewport:{width:1280,height:800}});
    await page.route('**/*.js',async route=>{await scripts;await route.continue();});
    await page.goto(web.origin+'/?q=old&limit=50',{waitUntil:'commit'});
    const input=page.getByRole('searchbox');await input.fill('new keyword');release();
    await expect(page.getByRole('button',{name:'主题切换'})).toBeVisible();
    await expect.poll(async()=>new URL(await page.locator('aside').getByRole('link',{name:'全部类别',exact:true}).getAttribute('href')??'/',web.origin).searchParams.get('q')).toBe('new keyword');
    await input.press('Enter');
    await expect.poll(()=>Object.fromEntries(new URL(page.url()).searchParams)).toEqual({q:'new keyword',limit:'50'});
    await expect(input).toHaveValue('new keyword');
  }finally{release();await browser.close();await web.stop();}
});

for(const engine of [chromium,webkit])test(`reader search discards earlier drafts when history entries share a URL (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,release=()=>{},begun=()=>{},hold=false;
  const pending=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>begun=resolve),searches:string[]=[];
  try{
    web=await startWebServer(fakeApi(async url=>{
      if(url.pathname==='/api/site/articles'){
        searches.push(url.searchParams.get('q')??'');const returning=hold;
        if(hold){hold=false;begun();await pending;}
        return readerPage([feedItem({id:'same-history',title:returning?'Returned history':'Search result'})],url);
      }
      if(['/api/site/sources','/api/site/categories'].includes(url.pathname))return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));
    const page=await browser.newPage({viewport:{width:1280,height:800},reducedMotion:'reduce'});
    await page.clock.install({time:new Date('2026-11-06T08:00:00Z')});await visitInteractiveFeed(page,web.origin+'/?q=old&limit=50');
    const input=page.getByRole('searchbox');await input.fill('temp');await input.press('Enter');await expect(page).toHaveURL(/q=temp/);
    await page.clock.pauseAt(new Date('2026-11-06T10:00:00Z'));
    // Replace the pushed search so two distinct history entries now have the same URL.
    await input.fill('old');await page.clock.runFor(400);await expect(page).toHaveURL(/q=old/);
    await expect(page.getByRole('status',{name:'文章分页信息',exact:true})).toContainText('共 1 篇');
    await input.fill('discard-before-history');hold=true;await page.evaluate(()=>history.back());await started;release();
    await expect(page.getByRole('link',{name:'Returned history',exact:true})).toBeVisible();await expect(input).toHaveValue('old');
    await page.clock.runFor(400);assert(!searches.includes('discard-before-history'));
    await expect.poll(()=>Object.fromEntries(new URL(page.url()).searchParams)).toEqual({q:'old',limit:'50'});
  }finally{release();await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`empty reader results can remove only the source or keyword (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const filters={q:'missing',sourceId:'source',category:'coding',topic:'mcp',limit:'50'};
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage(url.searchParams.has('q')&&url.searchParams.has('sourceId')?[]:[feedItem({id:'recovered',title:'Recovered article'})],url);
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI 编程'}]};
      if(url.pathname==='/api/site/sources')return {items:[{id:'source',name:'Source',url:null,description:null,articles:1,fulltext:false,latestAt:null}]};
      if(url.pathname==='/api/site/topics')return {topics:[{slug:'mcp',name:'MCP',group:'field',definition:'',brand:null,total:1,recent:1,indexable:true,latest:null}]};
    }));
    const page=await browser.newPage({viewport:{width:1280,height:800}});
    const dateRanges:Record<string,string>[]=[{},{from:'2026-10-01',to:'2026-10-28'}];
    for(const dates of dateRanges){
      const selected={...filters,...dates};
      for(const [key,label] of [['sourceId','移除来源：Source'],['q','移除搜索：missing']]){
        await visit(page,web.origin+'/?'+new URLSearchParams(selected));
        await expect(page.getByRole('group',{name:'文章分页控制',exact:true})).toHaveCount(0);
        await expect(page.getByRole('link',{name:'清除全部筛选',exact:true})).toHaveCount(1);
        await expect(page.getByText('按发布时间倒序',{exact:true})).toHaveCount(0);
        if(!dates.from){
          const href=await page.getByRole('link',{name:'查看 Source 的 1 篇文章',exact:true}).getAttribute('href');
          assert.deepEqual(Object.fromEntries(new URL(href!,web.origin).searchParams),{sourceId:'source',limit:'50'});
        }
        await page.getByRole('link',{name:label,exact:true}).click();
        await expect(page.getByRole('link',{name:'Recovered article',exact:true})).toBeVisible();
        const expected={...selected};delete expected[key as keyof typeof expected];
        assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),expected);
        await expect(page.getByRole('combobox',{name:'每页篇数',exact:true})).toHaveValue('50');
      }
    }
    const plain=await browser.newPage({javaScriptEnabled:false,viewport:{width:1280,height:800}});
    await plain.goto(web.origin+'/?'+new URLSearchParams(filters));await plain.getByRole('link',{name:'移除搜索：missing',exact:true}).click();
    await expect(plain.getByRole('link',{name:'Recovered article',exact:true})).toBeVisible();
    assert.deepEqual(Object.fromEntries(new URL(plain.url()).searchParams),{sourceId:'source',category:'coding',topic:'mcp',limit:'50'});
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`search shows the beginning of the results and history restores the selected article (${engine.name()})`,async()=>{
  const browser=await engine.launch();
  const items=Array.from({length:25},(_,i)=>feedItem({id:'result-'+i,title:'Result '+i}));
  const web=await startWebServer(fakeApi((url,res)=>{
    if(url.pathname==='/api/site/articles')return readerPage(items,url);
    if(url.pathname==='/api/site/topics')return {topics:[]};
    if(url.pathname==='/api/site/sources')return {items:[{id:"search-fixture",name:"Source",articles:25}]};
    if(url.pathname==='/api/site/categories')return {items:[]};
    if(url.pathname==='/api/site/items/result-12')return itemDetail({id:'result-12',title:'Result 12'});
    // A delayed engagement failure must not push the restored article down the page.
    if(url.pathname==='/api/site/engagement'){res.statusCode=503;return {};}
  }));
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    await visit(page,web.origin+'/');await page.evaluate(()=>scrollTo(0,1400));await page.keyboard.press('/');
    const input=page.getByRole('searchbox',{name:'搜索文章'}),first=page.getByRole('link',{name:'Result 0',exact:true});
    await expect(input).toBeFocused();
    const tooLong="one two three four five six seven";
    await input.fill(tooLong);
    await input.press("Enter");
    await expect(input).toHaveAttribute("aria-invalid","true");
    await expect(page.getByText(/最多输入 6 个关键词/)).toBeVisible();
    await expect(input).toHaveValue(tooLong);
    await page.waitForTimeout(400);
    assert.equal(new URL(page.url()).searchParams.has("q"),false);
    await page.getByRole("combobox",{name:"来源",exact:true}).selectOption("search-fixture");
    await expect(page).toHaveURL(/sourceId=search-fixture/);
    await expect(input).toHaveValue(tooLong);
    await expect(input).toHaveAttribute("aria-invalid","true");
    const source=page.getByRole("combobox",{name:"来源",exact:true});
    await source.selectOption("");
    await expect(page).toHaveURL(web.origin+"/");
    await expect(page.getByRole("link",{name:"清除全部筛选"})).toHaveCount(0);
    await expect(input).toHaveValue(tooLong);
    await expect(page.getByText(/最多输入 6 个关键词/)).toBeVisible();
    await source.selectOption("search-fixture");
    await page.getByRole("link",{name:"清除全部筛选"}).click();
    await expect(input).toHaveValue("");
    await expect(input).toHaveAttribute("aria-invalid","false");
    await input.fill('result');await expect(page).toHaveURL(/q=result/);
    await expect(first).toBeInViewport();await expect(input).toBeFocused();
    await page.evaluate(()=>scrollTo(0,1400));await input.press('Enter');await expect(first).toBeInViewport();
    const later=page.getByRole('link',{name:'Result 12',exact:true});await later.evaluate(el=>el.scrollIntoView({block:'center'}));
    const y=await page.evaluate(()=>scrollY);assert(y>500);await later.click();await expect(page).toHaveURL(/items\/result-12/);
    await page.goBack();await expect(later).toBeInViewport();await expect(later).toBeFocused();
    await expect(page.getByText(/互动数据暂时无法加载/)).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>scrollY)).toBeCloseTo(y,0);
  }finally{await browser.close();await web.stop();}
});

test('searched topic shortcuts come from the article response and keep empty alternatives in the overflow',async()=>{
  const browser=await chromium.launch();
  const topics=[{slug:'mcp',name:'Empty topic',total:0},{slug:'positive',name:'Available topic',total:1}];
  let extraSearches=0;
  const web=await startWebServer(fakeApi(url=>{
    if(url.pathname==='/api/site/articles')return {...readerPage([],url),topics};
    if(['/api/site/sources','/api/site/categories'].includes(url.pathname))return {items:[]};
    if(url.pathname==='/api/site/topics'){if(url.searchParams.has('q'))extraSearches++;return {topics:[]};}
  }));
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    await visit(page,web.origin+'/?q=match&topic=mcp');
    const tabs=page.getByRole('navigation',{name:'文章主题',exact:true});
    await expect(tabs.getByRole('link',{name:'Available topic'})).toBeVisible();
    await expect(tabs.getByRole('link',{name:'Empty topic'})).toHaveCount(0);
    await page.locator('summary').filter({hasText:'Empty topic'}).click();
    const overflow=page.getByRole('navigation',{name:'全部技术主题'});
    await expect(overflow.getByText('Empty topic · 0 篇',{exact:true})).toHaveAttribute('aria-current','page');
    await expect(overflow.getByRole('link',{name:'只看此主题：Empty topic'})).toHaveAttribute('href','/?topic=mcp');
    await page.keyboard.press('Escape');
    await page.getByRole('link',{name:'保留关键词，移除其他筛选'}).click();
    await expect(page).toHaveURL(web.origin+'/?q=match');
    await visit(page,web.origin+'/');await expect(page.getByRole('heading',{name:'暂未收录文章'})).toBeVisible();
    assert.equal(extraSearches,0);
  }finally{await browser.close();await web.stop();}
});

async function datePickerServer(onRead:()=>void=()=>{}){
  return startWebServer(fakeApi(url=>{
    if(url.pathname==='/api/site/articles'){onRead();return readerPage(Array.from({length:26},(_,i)=>feedItem({id:'dates-'+i,title:'Date result '+i})),url);}
    if(['/api/site/categories','/api/site/sources'].includes(url.pathname))return {items:[]};
    if(url.pathname==='/api/site/topics')return {topics:[]};
  }));
}

for(const engine of [chromium,webkit])test(`date picker opened from the server document stays open after hydration (${engine.name()})`,async()=>{
  const web=await datePickerServer(),browser=await engine.launch();
  let release=()=>{};
  const scripts=new Promise<void>(resolve=>release=resolve);
  try{
    const page=await browser.newPage({viewport:{width:1280,height:800}});
    await page.route('**/*.js',async route=>{await scripts;await route.continue();});
    await page.goto(web.origin+'/?from=2026-10-01',{waitUntil:'commit'});
    const trigger=page.locator('summary').filter({hasText:'2026-10-01'});
    const input=page.getByLabel('起始日期',{exact:true});
    // Native activation while WebKit still waits for the blocked module scripts to load.
    await trigger.evaluate(element=>(element as HTMLElement).click());
    assert.equal(await trigger.evaluate(element=>element.closest("details")?.open),true);
    release();
    await expect(page.getByRole('button',{name:'主题切换'})).toBeVisible();
    await expect(input).toBeVisible();
    await input.focus();await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
  }finally{release();await browser.close();await web.stop();}
});

for(const engine of [chromium,webkit])test(`date drafts validate after editing, normalize input and retain keyboard navigation (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;let reads=0;
  try{
    web=await datePickerServer(()=>reads++);
    const page=await browser.newPage({timezoneId:'America/Los_Angeles'});await visit(page,web.origin+'/?q=tools&from=2026-10-01&to=2026-10-27');
    const trigger=page.locator('summary').filter({hasText:'2026-10-01'});await trigger.click();
    const fromInput=page.getByLabel('起始日期',{exact:true}),toInput=page.getByLabel('结束日期',{exact:true}),apply=page.getByRole('button',{name:'应用日期',exact:true});
    await fromInput.fill('2026-10-');await expect(page.getByRole('alert')).toHaveCount(0);await expect(apply).toBeDisabled();
    await fromInput.press('Tab');await expect(page.getByRole('alert')).toContainText('完整日期');await expect(fromInput).toHaveAttribute('aria-invalid','true');
    await fromInput.fill('2026-02-30');await fromInput.press('Tab');await expect(page.getByRole('alert')).toContainText('日期不存在');
    await expect(toInput).toHaveAttribute('aria-invalid','false');
    await expect(page.getByRole('button',{name:'应用日期',exact:true})).toBeDisabled();assert.equal(reads,1);
    await fromInput.fill('2026-10-28');await fromInput.press('Tab');await expect(page.getByRole('alert')).toContainText('起始日期不能晚于结束日期');
    await expect(page.getByRole('button',{name:'应用日期',exact:true})).toBeDisabled();assert.equal(reads,1);
    await page.getByRole('button',{name:'取消',exact:true}).click();await trigger.click();await expect(fromInput).toHaveValue('2026-10-01');
    await fromInput.fill('2026/10/3');await fromInput.press('Tab');await expect(fromInput).toHaveValue('2026-10-03');await expect(page.getByRole('alert')).toHaveCount(0);
    await toInput.fill('2026/10/8');await toInput.press('Enter');await expect(page).toHaveURL(/from=2026-10-03&to=2026-10-08/);
    await page.locator('summary').filter({hasText:'2026-10-03'}).click();await page.getByRole('button',{name:'近7天',exact:true}).click();
    await expect(page).not.toHaveURL(/from=2026-10-03/);
    const preset=new URL(page.url()),from=preset.searchParams.get('from')!,to=preset.searchParams.get('to')!;assert.equal((Date.parse(to)-Date.parse(from))/86400000,6);
    await page.locator('summary').filter({hasText:from}).click();
    await expect(page.getByRole('button',{name:'近7天',exact:true})).toHaveAttribute('aria-pressed','true');
    await toInput.fill('2026-10-');await expect(page.getByRole('button',{name:'近7天',exact:true})).toHaveAttribute('aria-pressed','false');
    await expect(page.getByRole('alert')).toHaveCount(0);await toInput.press('Tab');await expect(page.getByRole('alert')).toContainText('完整日期');await expect(apply).toBeDisabled();
    await page.keyboard.press('Escape');await expect(page.locator('summary').filter({hasText:from})).toBeFocused();
    await page.locator('summary').filter({hasText:from}).click();await fromInput.fill('2026-10-03');await toInput.fill('2026-10-08');await apply.click();
    await page.locator('summary').filter({hasText:'2026-10-03'}).click();await page.getByRole('button',{name:'2026年10月3日',exact:true}).focus();await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('button',{name:'2026年10月4日',exact:true})).toBeFocused();await page.keyboard.press('PageUp');await expect(page.getByRole('button',{name:'2026年9月4日',exact:true})).toBeFocused();
    await page.keyboard.press('Escape');await page.setViewportSize({width:320,height:700});await page.locator('summary').filter({hasText:'2026-10-03'}).click();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await expect(page.getByRole('button',{name:'应用日期',exact:true})).toBeVisible();
    await fromInput.fill('2026-02-30');await page.getByRole('button',{name:'2026年10月5日',exact:true}).click();
    await expect(fromInput).toHaveValue('2026-10-05');await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('button',{name:'取消',exact:true}).click();await expect(page.locator('summary').filter({hasText:'2026-10-03'})).toBeFocused();
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`date calendar edits drafts while explicit presets clear immediately (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,reads=0;
  try{
    web=await datePickerServer(()=>reads++);
    const page=await browser.newPage();const initial='/?q=tools&from=2026-10-01&to=2026-10-27&page=2';await visit(page,web.origin+initial);
    const trigger=page.locator('summary').filter({hasText:'2026-10-01'}),from=page.getByLabel('起始日期',{exact:true}),to=page.getByLabel('结束日期',{exact:true});
    const apply=page.getByRole('button',{name:'应用日期',exact:true}),all=page.getByRole('button',{name:'不限日期',exact:true});
    await trigger.click();await to.click();await page.getByRole('button',{name:'2026年10月8日',exact:true}).click();
    await expect(from).toHaveValue('2026-10-01');await expect(to).toHaveValue('2026-10-08');
    await from.click();await page.getByRole('button',{name:'2026年10月3日',exact:true}).click();await expect(to).toHaveValue('2026-10-08');
    await expect(page.getByRole('status',{name:'已选日期范围'})).toContainText('共6天');
    await page.getByRole('button',{name:'2026年10月10日',exact:true}).hover();
    await expect(page.getByRole('status',{name:'日期范围预览'})).toContainText('共8天');await expect(to).toHaveValue('2026-10-08');assert.equal(reads,1);
    await page.getByRole('button',{name:'2026年10月3日',exact:true}).click();await expect(page.getByRole('status',{name:'已选日期范围'})).toContainText('共1天');
    await apply.click();await expect(page).toHaveURL(/from=2026-10-03&to=2026-10-03/);assert(!new URL(page.url()).searchParams.has('page'));
    const current=page.locator('summary').filter({hasText:'2026-10-03'});await current.click();await all.click();await expect(page).toHaveURL(web.origin+'/?q=tools');
    await page.locator('summary').filter({hasText:'不限日期'}).click();await from.fill('2026-10-05');await expect(apply).toBeEnabled();await apply.click();
    await expect(page).toHaveURL(/from=2026-10-05/);
    assert.equal(new URL(page.url()).searchParams.get('from'),'2026-10-05');assert(!new URL(page.url()).searchParams.has('to'));
    await page.locator('summary').filter({hasText:'2026-10-05'}).click();await all.click();await expect(page).toHaveURL(web.origin+'/?q=tools');await page.locator('summary').filter({hasText:'不限日期'}).click();await to.fill('2026-10-08');await apply.click();
    await expect(page).toHaveURL(/to=2026-10-08/);
    assert.equal(new URL(page.url()).searchParams.get('to'),'2026-10-08');assert(!new URL(page.url()).searchParams.has('from'));
    await page.locator('summary').filter({hasText:'2026-10-08'}).click();await all.click();await expect(page).toHaveURL(web.origin+'/?q=tools');
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`date month jumps retain drafts and today follows Beijing across time zones (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  try{
    web=await datePickerServer();const page=await browser.newPage({timezoneId:'America/Los_Angeles'});
    await page.clock.setFixedTime(new Date('2026-10-30T16:30:00Z'));await visit(page,web.origin+'/?from=2026-10-01');
    await page.locator('summary').filter({hasText:'2026-10-01'}).click();await page.getByRole('button',{name:'选择年月',exact:true}).click();
    await page.getByRole('spinbutton',{name:'年份',exact:true}).fill('2024');await page.getByRole('combobox',{name:'月份',exact:true}).selectOption('02');
    await page.locator('#reader-date-month').getByRole('button',{name:'跳转',exact:true}).click();await expect(page.getByRole('button',{name:'2024年2月29日',exact:true})).toBeVisible();
    await expect(page.getByLabel('起始日期',{exact:true})).toHaveValue('2026-10-01');await expect(page).toHaveURL(web.origin+'/?from=2026-10-01');
    await page.getByRole('button',{name:'选择年月',exact:true}).click();await page.getByRole('spinbutton',{name:'年份',exact:true}).fill('9999');await page.getByRole('combobox',{name:'月份',exact:true}).selectOption('12');
    await page.locator('#reader-date-month').getByRole('button',{name:'跳转',exact:true}).click();await expect(page.getByRole('button',{name:'9999年12月31日',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'下个月',exact:true})).toBeDisabled();
    await page.getByRole('button',{name:'设为今天',exact:true}).click();await expect(page.getByLabel('结束日期',{exact:true})).toHaveValue('2026-10-31');
    await expect(page.getByRole('button',{name:'2026年10月31日',exact:true})).toHaveAttribute('aria-current','date');
    await page.getByRole('button',{name:'应用日期',exact:true}).click();await expect(page).toHaveURL(/from=2026-10-01&to=2026-10-31/);
  }finally{await browser.close();await web?.stop();}
});

test("anonymous article browsing preserves source and date filters in the URL", async()=>{
  const article=itemDetail({id:"reader-ui",title:"Agent memory in practice",summary:null,source:{id:"source-ui",name:"Source UI"},author:"Author",
    links:{original:"https://example.com/article"},publishedAt:null,discoveredAt:"2026-10-27T02:00:00Z",timelineAt:"2026-10-27T02:00:00Z",
    category:null,tags:[],engagement:{views:0,likes:0},bodyState:{status:"ready",bodyRevision:1,refreshPending:false,issues:[]},
    bodyHtml:"<h2 id=\"sec-1\">Original reading</h2><p>Original body stays readable.</p>",outline:[{id:"sec-1",text:"Original reading",level:2}],topics:[]});
  const browser=await chromium.launch();
  let web:WebServer|undefined;
  try {
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==="/api/site/articles") return readerPage([article],url);
      if(url.pathname==="/api/site/sources") return {items:[{id:"source-ui",name:"Source UI",url:"https://example.com",description:null,articles:1,fulltext:true}]};
      if(url.pathname==="/api/site/topics") return {groups:[],topics:[]};
      if(url.pathname==="/api/site/categories") return {items:[{id:"uncategorized",name:"待分类"}]};
      if(url.pathname==="/api/site/items/reader-ui") return article;
    }));
    const page=await browser.newPage();
    await visit(page,web.origin+"/");
    await expect(page.getByRole("link",{name:"Agent memory in practice",exact:true})).toBeVisible();
    await page.getByLabel("来源",{exact:true}).selectOption("source-ui");
    await expect(page).toHaveURL(/sourceId=source-ui/);
    await page.locator('summary').filter({hasText:'不限日期'}).click();
    await page.getByLabel("起始日期",{exact:true}).fill("2026-10-01");
    await page.getByLabel("结束日期",{exact:true}).fill("2026-10-27");
    await page.getByRole("button",{name:"应用日期"}).click();
    await expect(page).toHaveURL(/from=2026-10-01/);
    assert.equal(new URL(page.url()).searchParams.get("from"),"2026-10-01");
    await page.getByRole("link",{name:"清除全部筛选",exact:true}).click();
    await expect(page).toHaveURL(web.origin+"/");
    await expect(page.getByLabel("来源",{exact:true})).toHaveValue("");
    await page.getByLabel("来源",{exact:true}).selectOption("source-ui");
    await expect(page).toHaveURL(/sourceId=source-ui/);
    await page.locator('summary').filter({hasText:'不限日期'}).click();
    await page.getByLabel("起始日期",{exact:true}).fill("2026-10-01");
    await page.getByLabel("结束日期",{exact:true}).fill("2026-10-27");
    await page.getByRole("button",{name:"应用日期"}).click();
    await expect(page).toHaveURL(/from=2026-10-01/);
    await page.reload();
    await expect(page.getByLabel("来源",{exact:true})).toHaveValue("source-ui");
    await page.getByRole("link",{name:"Agent memory in practice",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Agent memory in practice"})).toBeVisible();
    await expect(page.getByText("Original body stays readable.")).toBeVisible();
    await expect(page.getByText(/收录时间/).first()).toBeVisible();
    const response=await page.request.get(web.origin+"/items/reader-ui");
    assert.match(response.headers()["cache-control"]??"",/no-store/);
    await page.goBack();
    await expect(page.getByLabel("起始日期",{exact:true})).toHaveValue("2026-10-01");
  } finally { await browser.close();await web?.stop(); }
});

for(const engine of [chromium,webkit])test(`article rows show available localized summaries and retain Beijing dates (${engine.name()})`,async()=>{
  const items=[
    feedItem({id:"after-midnight",title:"After Beijing midnight",metadataTranslation:{title:"After Beijing midnight",summary:"中文摘要"},publishedAt:"2026-10-24T16:30:00Z",timelineAt:"2026-10-24T16:30:00Z"}),
    feedItem({id:"before-midnight",title:"Before Beijing midnight",publishedAt:"2026-10-24T15:30:00Z",timelineAt:"2026-10-24T15:30:00Z"}),
    feedItem({id:"discovery-date",title:"Article without publication date",summary:null,publishedAt:null,discoveredAt:"2026-10-23T17:00:00Z",timelineAt:"2026-10-23T17:00:00Z"}),
    feedItem({id:"previous-year",title:"Previous year article",metadataTranslation:{title:"Previous year article",summary:null},publishedAt:"2025-10-24T16:30:00Z",timelineAt:"2025-10-24T16:30:00Z"}),
  ];
  const browser=await engine.launch();let web:WebServer|undefined;
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==="/api/site/articles")return readerPage(items,url);
      if(url.pathname==="/api/site/sources")return {items:[]};
      if(url.pathname==="/api/site/topics")return {groups:[],topics:[]};
      if(url.pathname==="/api/site/categories")return {items:[]};
    }));
    const page=await browser.newPage({timezoneId:"America/Los_Angeles"});await visit(page,web.origin+"/");
    await expect(page.locator('main article h2')).toHaveText(items.map(item=>item.title));
    await expect(page.locator('main article time')).toHaveText(['2026年10月25日','2026年10月24日','收录于 2026年10月24日','2025年10月25日']);
    await expect(page.getByText('中文摘要',{exact:true})).toBeVisible();
    await expect(page.getByText('固定摘要',{exact:true})).toHaveCount(2);
    await expect(page.getByLabel('收藏暂未开放')).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])for(const [query,label] of [
  ["category=agents","类别"],["topic=mcp","主题"],["from=2026-10-01","日期"],["sourceId=one","来源"],
] as const)test(`removing the last ${label} preserves an invalid draft without searching (${engine.name()})`,async()=>{
  const requested:string[]=[];
  const web=await startWebServer(fakeApi(url=>{
    if(url.pathname==='/api/site/articles'){
      requested.push(url.search);
      return readerPage([feedItem({id:"one",title:"Example"})],url);
    }
    if(url.pathname==='/api/site/categories')return {items:[{id:"agents",name:"Agents"}]};
    if(url.pathname==='/api/site/sources')return {items:[{id:"one",name:"One",articles:1}]};
    if(url.pathname==='/api/site/topics')return {topics:[{slug:"mcp",name:"MCP",group:"field",definition:"",brand:null,total:1,recent:1,indexable:true,latest:null}]};
  }));
  const browser=await engine.launch();
  try{
    const page=await browser.newPage({viewport:{width:1280,height:800}});
    const start=web.origin+"/?"+query;
    await visit(page,start);
    const input=page.getByRole("searchbox"),draft="one two three four five six seven";
    const remove=page.getByRole("link",{name:new RegExp("^移除"+label+"：")});
    await input.fill(draft);await input.press("Enter");
    await expect(input).toHaveAttribute("aria-invalid","true");
    if(engine===chromium){await remove.focus();await page.keyboard.press("Enter");}
    else await remove.click();
    await expect(page).toHaveURL(web.origin+"/");await expect(remove).toHaveCount(0);
    await expect(input).toHaveValue(draft);await expect(page.getByText(/最多输入 6 个关键词/)).toBeVisible();
    await page.goBack();await expect(page).toHaveURL(start);await expect(input).toHaveValue("");
    await input.fill(draft);await page.getByRole("button",{name:"清除搜索",exact:true}).click();
    await expect(input).toHaveValue("");await expect(remove).toBeVisible();
    await input.fill(draft);await page.getByRole("link",{name:"清除全部筛选"}).click();
    await expect(page).toHaveURL(web.origin+"/");await expect(input).toHaveValue("");
    assert.ok(requested.length>=2);
    assert.ok(requested.every(search=>!new URLSearchParams(search).has("q")));
  }finally{await browser.close();await web.stop();}
});

test('single reader filters stay visible and removable after collapsing the sidebar',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage(Array.from({length:51},(_,i)=>feedItem({id:'filter-'+i,title:'Article '+i})),url);
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI Coding'}]};
      if(url.pathname==='/api/site/sources')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));
    const page=await browser.newPage({viewport:{width:1280,height:800}});
    const path='/?category=coding&limit=50&page=2';await visit(page,web.origin+path);
    await page.getByRole('button',{name:'收起侧栏',exact:true}).click();
    const filters=page.getByLabel('当前筛选',{exact:true}),remove=filters.getByRole('link',{name:'移除类别：AI Coding',exact:true});
    await expect(remove).toBeVisible();await expect(filters.getByRole('link',{name:'清除全部筛选',exact:true})).toBeVisible();
    await remove.focus();await page.keyboard.press('Enter');
    await expect(page).toHaveURL(web.origin+'/?limit=50');await expect(filters).toHaveCount(0);
    await page.goBack();await expect(page).toHaveURL(web.origin+path);await expect(remove).toBeVisible();
    await expect(page.getByRole('button',{name:'展开侧栏',exact:true})).toBeVisible();
  }finally{await browser.close();await web?.stop();}
});

test('reader topic counts follow the other filters without the selected topic or pagination',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;const topicQueries:Record<string,string>[]=[];
  const topics=Array.from({length:12},(_,i)=>({slug:'topic-'+i,name:'技术主题 '+i,group:'field',definition:'Topic',brand:null,total:11,recent:0,indexable:true,latest:null}));
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage(Array.from({length:51},(_,i)=>feedItem({id:'facet-'+i,title:'Article '+i})),url);
      if(url.pathname==='/api/site/sources')return {items:[{id:'source',name:'Source'}]};
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI Coding'}]};
      if(url.pathname==='/api/site/topics'){
        topicQueries.push(Object.fromEntries(url.searchParams));
        return {topics:topics.map(topic=>({...topic,total:url.searchParams.has('sourceId')?0:11}))};
      }
    }));
    const page=await browser.newPage({viewport:{width:1280,height:800}});
    await visit(page,web.origin+'/?sourceId=source&category=coding&q=tools&from=2026-11-01&to=2026-11-13&topic=topic-11&page=2&limit=50');
    assert.deepEqual(topicQueries.at(-1),{sourceId:'source',category:'coding',q:'tools',from:'2026-11-01',to:'2026-11-13'});
    const trigger=page.locator('summary').filter({hasText:/技术主题 11/}),topic=page.getByRole('navigation',{name:'全部技术主题'}).getByRole('link',{name:'技术主题 11',exact:true});
    await trigger.click();await expect(topic).toHaveCount(0);
    await expect(page.getByText('技术主题 11 · 0 篇',{exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:'只看此主题：技术主题 11',exact:true})).toHaveAttribute('href','/?limit=50&topic=topic-11');
    await page.keyboard.press('Escape');
    await page.getByLabel('当前筛选',{exact:true}).getByRole('link',{name:'移除来源：Source',exact:true}).click();
    await expect(page).not.toHaveURL(/sourceId=/);await trigger.click();await expect(topic).toContainText('11');
    assert.deepEqual(topicQueries.at(-1),{category:'coding',q:'tools',from:'2026-11-01',to:'2026-11-13'});
  }finally{await browser.close();await web?.stop();}
});

test("category and topic navigation combine, paginate and independently clear",async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==="/api/site/articles")return readerPage(Array.from({length:26},(_,i)=>feedItem({id:'article-'+i,title:i===25?'Second page':i===0?'First page':'Article '+i})),url);
      if(url.pathname==="/api/site/sources")return {items:[{id:"source-ui",name:"Source UI",url:null,description:null,articles:2,fulltext:false}]};
      if(url.pathname==="/api/site/topics")return {groups:[],topics:[{slug:"mcp",name:"MCP",group:"field",definition:"Tool use",brand:null,total:2,recent:2,indexable:true,latest:null}]};
      if(url.pathname==="/api/site/categories")return {items:[{id:"uncategorized",name:"待分类"},{id:"agents",name:"智能体工程"}]};
    }));
    const page=await browser.newPage();
    for(const path of ["/","/all","/sources/source-ui","/topics/mcp"]){
      await visit(page,web.origin+path);
      await page.getByRole('navigation',{name:'文章类别'}).getByRole('link',{name:'智能体工程',exact:true}).click();
      await expect(page).toHaveURL(/category=agents/);
      await page.getByRole('navigation',{name:'文章主题'}).getByRole('link',{name:'MCP',exact:true}).click();
      await expect(page).toHaveURL(/category=agents/);
      assert.equal(new URL(page.url()).pathname,"/");
      await expect(page.getByRole("link",{name:"First page",exact:true})).toBeVisible();
      await page.getByRole("link",{name:"下一页",exact:true}).click();
      await expect(page.getByRole("link",{name:"Second page",exact:true})).toBeVisible();
      const next=new URL(page.url());assert.equal(next.pathname,"/");assert.equal(next.searchParams.get("category"),"agents");assert.equal(next.searchParams.get("topic"),"mcp");
      await page.getByRole('navigation',{name:'文章类别'}).getByRole('link',{name:'全部类别',exact:true}).click();
      await expect(page).not.toHaveURL(/category=/);
      assert.equal(new URL(page.url()).searchParams.get('topic'),'mcp');assert.equal(new URL(page.url()).searchParams.has('category'),false);assert.equal(new URL(page.url()).searchParams.has('page'),false);
      await page.getByRole('navigation',{name:'文章主题'}).getByRole('link',{name:'全部主题',exact:true}).click();
      await expect(page).not.toHaveURL(/topic=/);
      await page.getByLabel('来源',{exact:true}).selectOption('');
      await expect(page).toHaveURL(web.origin+"/");
      await expect(page.getByRole('navigation',{name:'文章类别'}).getByRole('link',{name:'全部类别',exact:true})).toHaveAttribute('aria-current','page');
      await expect(page.getByRole("link",{name:"First page",exact:true})).toBeVisible();
      await expect(page.getByRole('navigation',{name:'文章主题'}).getByRole('link',{name:'全部主题',exact:true})).toHaveAttribute('aria-current','page');
      await expect(page.getByLabel("来源",{exact:true})).toHaveValue("");
    }
  }finally{await browser.close();await web?.stop();}
});
