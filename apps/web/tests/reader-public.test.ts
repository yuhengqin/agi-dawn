import assert from "node:assert/strict";
import { test } from "node:test";
import { searchSnippet } from "@agidawn/contracts/search";
import { chromium, webkit, expect } from "./browser.ts";
import { fakeApi, feedItem, itemDetail, readerPage, startWebServer, visit, type WebServer } from "./web-server.ts";
import type { Page } from "@playwright/test";

test('parallel reading keeps original text separate from passage offsets and finds original search hits',async()=>{
  const article=itemDetail({id:'paired',title:'工程记录',body:{html:'<p>第一个段落。</p><p>第二个段落。</p>',outline:[],
    language:'translation',contentLanguage:'zh',complete:true,readingMinutes:1,
    parallel:[{block:0,original:'First <test> paragraph.'},{block:1,original:'Second paragraph.'}]}});
  const web=await startWebServer(fakeApi(url=>url.pathname==='/api/site/items/'+article.id?article:undefined)),browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1280,height:800},permissions:['clipboard-read','clipboard-write']});
    await visit(page,web.origin+'/items/'+article.id+'?q=First&match=body:original');
    const region=page.getByRole('region',{name:'文章正文'}),toggle=page.getByRole('button',{name:'逐段对照',exact:true});
    const original=region.getByText('First <test> paragraph.',{exact:true});
    await expect(original).not.toBeVisible();
    await region.locator('p').first().hover();
    await region.getByRole('button',{name:'查看本段原文'}).first().click();
    await expect(original).toBeVisible();
    await expect(region.getByText('Second paragraph.')).not.toBeVisible();
    await toggle.focus();await page.keyboard.press('Enter');
    await expect(region.getByText('Second paragraph.')).toBeVisible();
    await expect(page.getByRole('region',{name:'搜索定位'})).toContainText('当前页面 1 处匹配');
    await region.locator('p').last().evaluate(p=>getSelection()!.selectAllChildren(p));
    await page.getByRole('group',{name:'选中文字操作'}).getByRole('button',{name:'分享'}).click();
    const dialog=page.getByRole('dialog',{name:'分享这段文字'});
    await expect(dialog.locator('blockquote')).toHaveText('第二个段落。');
    await dialog.getByRole('button',{name:'复制链接'}).click();
    const link=await page.evaluate(()=>navigator.clipboard.readText());
    assert.match(link,/-7-13$/);
    await page.keyboard.press('Escape');await toggle.click();await expect(original).not.toBeVisible();
  }finally{await browser.close();await web.stop();}
});

test('public passage tools share visible math and reveal horizontally scrolled code',async()=>{
  const article=itemDetail({id:'share-code',title:'公式与代码',bodyHtml:
    '<p>取 <span data-reader-math="katex"><span class="katex"><span class="katex-mathml">hidden alternative</span><span class="katex-html" aria-hidden="true"><span class="mord">x</span></span></span></span> 的值。</p>'+
    '<pre data-language="javascript"><code>'+('long_line '.repeat(110))+'TARGET</code></pre>'});
  const web=await startWebServer(fakeApi(url=>url.pathname==='/api/site/items/'+article.id?article:undefined)),browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1024,height:700},permissions:['clipboard-read','clipboard-write']});
    await visit(page,web.origin+'/items/'+article.id);
    const body=page.getByRole('region',{name:'文章正文'}),menu=page.getByRole('group',{name:'选中文字操作'}),share=page.getByRole('dialog',{name:'分享这段文字'});
    await body.locator('p').evaluate(p=>getSelection()!.selectAllChildren(p));
    await expect(menu).toBeVisible();await page.keyboard.press('Tab');await expect(menu.getByRole('button',{name:'分享',exact:true})).toBeFocused();
    await expect(menu.getByRole('button',{name:'划线',exact:true})).toHaveCount(0);
    await menu.getByRole('button',{name:'分享',exact:true}).click();await expect(share.locator('blockquote')).toHaveText('取 x 的值。');
    await page.keyboard.press('Escape');
    await expect(menu.getByRole('button',{name:'分享',exact:true})).toBeFocused();
    await body.focus();
    const code=body.locator('pre code');
    await code.evaluate(el=>{
      const scroller=el.closest('pre')!;scroller.scrollLeft=scroller.scrollWidth;
      const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      let node=walker.nextNode();while(node&&!node.textContent!.includes('TARGET'))node=walker.nextNode();
      const range=new Range(),start=node!.textContent!.indexOf('TARGET');range.setStart(node!,start);range.setEnd(node!,start+6);
      const s=getSelection()!;s.removeAllRanges();s.addRange(range);
    });
    await menu.getByRole('button',{name:'分享',exact:true}).click();await expect(share.locator('blockquote')).toHaveText('TARGET');
    await share.getByRole('button',{name:'复制链接'}).click();const url=await page.evaluate(()=>navigator.clipboard.readText());
    const receiver=await browser.newPage({viewport:{width:1024,height:700}});await visit(receiver,url);
    await expect.poll(()=>receiver.locator('pre').evaluate(el=>el.scrollLeft)).toBeGreaterThan(100);
  }finally{await browser.close();await web.stop();}
});

test('article Escape closes settings before focus mode and page scrolling dismisses reading settings',async()=>{
  const article=itemDetail({id:'reading-dismiss',title:'Reading keyboard controls',bodyHtml:('<p>'+('Saved article text. '.repeat(100))+'</p>').repeat(20)});
  const web=await startWebServer(fakeApi(url=>{
    if(url.pathname==='/api/site/items/'+article.id)return article;
    if(url.pathname==='/api/site/engagement')return {items:[{id:article.id,views:0,likes:0,liked:false}]};
    if(url.pathname.endsWith('/view'))return {id:article.id,views:1,likes:0,liked:false};
  })),browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});await visit(page,web.origin+'/items/'+article.id);
    await page.getByRole('button',{name:'开启专注模式',exact:true}).click();
    await page.getByLabel('阅读设置',{exact:true}).click();await page.keyboard.press('Escape');
    await expect(page.getByRole('slider',{name:'正文字号',exact:true})).toBeHidden();
    await expect(page.getByRole('button',{name:'退出专注模式',exact:true})).toBeVisible();
    await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'开启专注模式',exact:true})).toBeFocused();
    await page.getByLabel('阅读设置',{exact:true}).click();await page.mouse.move(700,500);await page.mouse.wheel(0,400);
    await expect(page.getByRole('slider',{name:'正文字号',exact:true})).toBeHidden();
  }finally{await browser.close();await web.stop();}
});

test('an empty pending article does not invite readers to a missing summary',async()=>{
  const article=itemDetail({id:'empty-pending',title:'No content yet',summary:null,intro:null,bodyHtml:null,bodyState:{status:'pending',bodyRevision:null,refreshPending:false,issues:[]}});
  const web=await startWebServer(fakeApi(url=>url.pathname==='/api/site/items/'+article.id?article:undefined)),browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});await visit(page,web.origin+'/items/'+article.id);
    await expect(page.getByRole('status').filter({hasText:'全文暂未就绪'})).toContainText('访问原文');
    await expect(page.getByRole('status').filter({hasText:'全文暂未就绪'})).not.toContainText('阅读摘要');
  }finally{await browser.close();await web.stop();}
});

for(const engine of [chromium,webkit])test(`article language labels identify Chinese originals without calling them site translations (${engine.name()})`,async()=>{
  const original=itemDetail({id:'chinese-original',title:'Original title',body:{html:'<p>这段中文正文包含检索词。</p>',outline:[],language:'original',contentLanguage:'zh',complete:true,readingMinutes:1},matches:[{field:'body',language:'original',snippet:'这段中文正文包含检索词。'}]});
  const translated=itemDetail({id:'site-translation',title:'Translated title',translation:{bodyHtml:'<p>这是本站译文。</p>',outline:[],complete:true}});
  const english=itemDetail({id:'english-original',title:'English title',bodyHtml:'<p>This prose remains English.</p>'});
  const unavailable=itemDetail({id:'no-body-label',title:'No body',bodyHtml:null});
  const articles=[original,translated,english,unavailable],web=await startWebServer(fakeApi(url=>articles.find(article=>url.pathname==='/api/site/items/'+article.id))),browser=await engine.launch();
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});await visit(page,web.origin+'/items/'+original.id+'?q=检索词');
    await expect(page.getByText('中文正文',{exact:true})).toBeVisible();await expect(page.getByText('中文译文',{exact:true})).toHaveCount(0);
    await expect(page.getByRole('region',{name:'搜索定位',exact:true})).not.toContainText('当前显示中文译文');
    await visit(page,web.origin+'/items/'+translated.id);await expect(page.getByText('中文译文',{exact:true})).toBeVisible();await expect(page.getByText('中文正文',{exact:true})).toHaveCount(0);
    for(const article of [english,unavailable]){await visit(page,web.origin+'/items/'+article.id);await expect(page.getByText('中文正文',{exact:true})).toHaveCount(0);await expect(page.getByText('中文译文',{exact:true})).toHaveCount(0);}
  }finally{await browser.close();await web.stop();}
});

test('code wrapping is controllable and preserves the original copied source',async()=>{
  const source='  preserve this indentation and every character. '.repeat(50)+'\n';
  const article=itemDetail({id:'code-wrapping',title:'Readable long prompts',bodyHtml:'<pre data-code-kind="prompt"><code>'+source+'</code></pre>'});
  const web=await startWebServer(fakeApi(url=>url.pathname==='/api/site/items/'+article.id?article:undefined)),browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});await visit(page,web.origin+'/items/'+article.id);
    const wrap=page.getByRole('button',{name:'代码自动换行',exact:true}),pre=page.getByRole('region',{name:'文章正文',exact:true}).locator('pre');
    await expect(wrap).toHaveAttribute('aria-pressed','true');
    assert.ok(await pre.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await wrap.click();await expect(wrap).toHaveAttribute('aria-pressed','false');
    assert.ok(await pre.evaluate(el=>el.scrollWidth>el.clientWidth));
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(text:string)=>{(window as Window&{copiedCode?:string}).copiedCode=text;}}}));
    await page.getByRole('button',{name:'复制代码',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>(window as Window&{copiedCode?:string}).copiedCode)).toBe(source);
  }finally{await browser.close();await web.stop();}
});

// Keep sampling the visible image throughout loading, zoom and the handoff to the viewer.
async function sampleViewerMotion(page:Page,selector:string){
  return page.evaluate(async selector=>{
    const opening=!document.querySelector('[role="dialog"]');
    const visible=(image:HTMLImageElement)=>image.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
    const snapshot=()=>{
      const dialog=document.querySelector('[role="dialog"]');
      const images=[...dialog?.querySelectorAll('img')??[]].filter(visible);
      const rect=images.map(img=>img.getBoundingClientRect()).sort((a,b)=>b.width-a.width)[0];
      const visibleSources=[...document.querySelectorAll<HTMLImageElement>('img[role="button"]')].filter(visible).map(img=>img.alt);
      return {box:rect?{x:rect.x,y:rect.y,width:rect.width,height:rect.height}:null,focused:!!dialog?.contains(document.activeElement),visibleSources};
    };
    const frames:ReturnType<typeof snapshot>[]=[],zoomPath:ReturnType<typeof snapshot>[]=[];
    // WebKit can deliver two frames more than an entire transition apart on a busy runner.
    // Measure the browser's interpolation too, restoring its clock before the next paint.
    const observer=new MutationObserver(changes=>{
      for(const {target} of changes){
        if(!(target instanceof HTMLImageElement)||!target.closest('[role="dialog"]')||!visible(target))continue;
        const zoom=target.getAnimations().find(animation=>animation instanceof CSSTransition&&animation.transitionProperty==='transform');
        const duration=zoom?.effect?.getTiming().duration;
        if(!zoom||zoom.currentTime===null||typeof duration!=='number'||duration<=0)continue;
        observer.disconnect();
        const time=zoom.currentTime;
        try{
          // Stop just short of completion so the transition keeps running normally.
          for(const fraction of [0,0.5,0.999]){
            zoom.currentTime=duration*fraction;
            zoomPath.push(snapshot());
          }
        }finally{zoom.currentTime=time;}
        break;
      }
    });
    observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['style']});
    if(selector==='Escape'){
      const target=document.activeElement!;
      for(const type of ['keydown','keyup'])target.dispatchEvent(new KeyboardEvent(type,{key:'Escape',code:'Escape',bubbles:true}));
    }else (document.querySelector(selector) as HTMLElement).click();
    const start=performance.now();
    await new Promise<void>((resolve,reject)=>{
      const frame=()=>{
        const dialog=document.querySelector('[role="dialog"]');
        frames.push(snapshot());
        // Include the lazy load and handoff. Zoom is enabled only once the viewer is interactive.
        if(opening?dialog?.querySelector('button[aria-label="放大图片"]:enabled'):!dialog)resolve();
        else if(performance.now()-start>5000)reject(new Error(`Image viewer did not finish ${opening?'opening':'closing'}`));
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }).finally(()=>observer.disconnect());
    return {frames,zoomPath};
  },selector);
}

test('article like controls share pending requests and recover together after a failure',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,release=()=>{},begun=()=>{},fail=false,liked=false;
  let pending=Promise.resolve(),started=Promise.resolve();const methods:string[]=[];
  const gate=()=>{pending=new Promise<void>(resolve=>release=resolve);started=new Promise<void>(resolve=>begun=resolve);};
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/items/shared-like')return itemDetail({id:'shared-like',title:'Shared likes',bodyHtml:'<p>Short article.</p>'});
      if(url.pathname==='/api/site/articles')return readerPage([feedItem({id:'shared-like',title:'Shared likes'})],url);
      if(url.pathname==='/api/site/sources'||url.pathname==='/api/site/categories')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
      if(url.pathname==='/api/site/engagement')return {items:[{id:'shared-like',views:1,likes:liked?1:0,liked}]};
      if(url.pathname==='/api/site/items/shared-like/view')return {id:'shared-like',views:1,likes:liked?1:0,liked};
      if(url.pathname==='/api/site/items/shared-like/like'){
        methods.push(req.method!);begun();await pending;if(fail){res.statusCode=503;return {};}
        liked=req.method==='PUT';return {id:'shared-like',views:1,likes:liked?1:0,liked};
      }
    }));
    const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});await visit(page,web.origin+'/items/shared-like');
    const top=page.getByRole('button',{name:/^(?:取消)?点赞$/}),bottom=page.getByRole('contentinfo',{name:'文章后续阅读'}).getByRole('button',{name:/点赞/});
    gate();await bottom.click();await started;await expect(top).toHaveAttribute('aria-pressed','true');await expect(bottom).toHaveAttribute('aria-pressed','true');
    await top.click();await expect(bottom).toHaveAttribute('aria-pressed','false');assert.deepEqual(methods,['PUT']);
    release();await expect.poll(()=>methods).toEqual(['PUT','DELETE']);await expect.poll(()=>liked).toBe(false);
    fail=true;gate();await bottom.click();await started;await expect(top).toHaveAttribute('aria-pressed','true');release();
    await expect(page.getByRole('status')).toContainText('点赞未能保存');await expect(top).toBeEnabled();await expect(bottom).toBeEnabled();
    await expect(top).toHaveAttribute('aria-pressed','false');await expect(bottom).toHaveAttribute('aria-pressed','false');
    fail=false;gate();await top.click();await started;release();await expect(top).toHaveAttribute('aria-pressed','true');await expect(bottom).toHaveAttribute('aria-pressed','true');
    await expect.poll(()=>liked).toBe(true);
    gate();await top.click();await started;await bottom.click();
    await page.locator('aside').first().getByRole('link',{name:'文章',exact:true}).click();
    await expect(page).toHaveURL(web.origin+'/');release();
    await expect.poll(()=>methods.slice(-2)).toEqual(['DELETE','PUT']);
    await expect.poll(()=>liked).toBe(true);
    await expect(page.getByRole('button',{name:'取消点赞',exact:true})).toHaveAttribute('aria-pressed','true');
  }finally{release();await browser.close();await web?.stop();}
});

function recommendation(id:string,title:string,rankGroup=1){
  return {id,title,source:'阅读来源',publishedAt:'2026-10-05T00:00:00Z',discoveredAt:'2026-10-06T00:00:00Z',readingMinutes:4,rankGroup};
}

test('recommendations show only title and reading metadata with a separate chronology',async()=>{
  const item=itemDetail({id:'current',title:'当前文章',publishedAt:'2026-10-04T04:00:00Z',related:[
    recommendation('later','后续讨论'),
    {...recommendation('prior','更早的研究'),publishedAt:'2026-10-01T00:00:00Z'},
    {...recommendation('other','相关实验'),publishedAt:null},
  ]});
  const web=await startWebServer(fakeApi(url=>url.pathname==='/api/site/items/current'?item:undefined));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1360,height:820}});
    await visit(page,web.origin+'/items/current');
    const region=page.getByRole('region',{name:'推荐阅读'});
    await expect(region.getByRole('listitem')).toHaveCount(3);
    await expect(region).not.toContainText(/共同主题|同一来源|共同标签|固定摘要/);
    await expect(region.getByRole('link',{name:'相关实验'})).toHaveAccessibleDescription(/阅读来源.*收录于.*约 4 分钟/);
    const toggle=page.getByRole('button',{name:'按时间查看'});
    await toggle.press('Enter');
    const rows=page.getByRole('region',{name:'关联时间线'}).getByRole('listitem');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText('更早的研究');await expect(rows.nth(1)).toContainText('正在阅读');
    await expect(rows.nth(2)).toContainText('后续讨论');await expect(rows.nth(3)).toContainText('收录于');
    await toggle.click();await expect(rows).toHaveCount(0);
  }finally{await browser.close();await web.stop();}
});

test('desktop reading improvements expose search evidence, immediate presets and an article footer',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  const item=feedItem({id:'experience',title:'Agent cost guide',readingMinutes:4,matches:[{field:'body',language:'translation',snippet:'The cost of each task is visible here.'}],bodyState:{status:'partial',bodyRevision:1,refreshPending:false,issues:[{kind:'missing-figure',message:'部分图表未保存，请查看原文。'}]}});
  const article=itemDetail({...item,body:{html:'<h2 id="sec-1">Section</h2><p>Readable article.</p>',outline:[{id:'sec-1',text:'Section',level:2}],language:'translation',contentLanguage:'zh',complete:true,readingMinutes:4},intro:null,related:[recommendation('related','Another useful article')]});
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage([item],url);
      if(url.pathname==='/api/site/items/experience')return article;
      if(url.pathname==='/api/site/items/related')return itemDetail({id:'related',title:'Another useful article'});
      if(url.pathname==='/api/site/engagement')return {items:[{id:item.id,views:0,likes:0,liked:false}]};
      if(url.pathname==='/api/site/categories'||url.pathname==='/api/site/sources')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
      if(url.pathname==='/api/auth/session')return {authenticated:false};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900}});await visit(page,web.origin+'/?q=cost');
    await expect(page.locator('main h2 mark')).toHaveText('cost');
    await expect(page.getByText('正文译文命中：',{exact:false})).toHaveCount(0);
    await expect(page.getByText('约 4 分钟',{exact:true})).toBeVisible();
    await expect(page.getByText('正文不完整',{exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'点赞',exact:true})).toHaveText('');
    await expect(page.getByText('阅读 0',{exact:true})).toHaveCount(0);
    await page.locator('summary').filter({hasText:'不限日期'}).click();await page.getByRole('button',{name:'近7天',exact:true}).click();
    await expect(page).toHaveURL(/from=\d{4}-\d{2}-\d{2}/);await expect(page.getByRole('button',{name:'应用日期',exact:true})).toBeHidden();
    await page.locator('main ol > li').first().click({position:{x:10,y:5}});await expect(page).toHaveURL(web.origin+'/items/experience?q=cost&match=body%3Atranslation');
    await expect(page.getByText('中文译文',{exact:true})).toBeVisible();
    await expect(page.getByRole('contentinfo',{name:'文章后续阅读'})).toContainText('Another useful article');
    await expect(page.getByRole('contentinfo',{name:'文章后续阅读'}).getByRole('link',{name:'文末打开原文',exact:true})).toBeVisible();
    const recommendation=page.getByRole('contentinfo',{name:'文章后续阅读'}).getByRole('listitem').first();
    await recommendation.scrollIntoViewIfNeeded();
    const box=await recommendation.boundingBox();assert(box);
    await recommendation.click({position:{x:box.width-10,y:box.height/2}});
    await expect(page).toHaveURL(/\/items\/related$/);
  }finally{await browser.close();await web?.stop();}
});

test('Geoffrey Huntley articles omit repeated footer actions while keeping the header and further reading',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  const article=itemDetail({id:'huntley-footer',title:'Huntley article',source:{id:'geoffrey-huntley',name:'Geoffrey Huntley'},author:'Geoffrey Huntley',
    topics:[{slug:'mcp',name:'MCP'}],related:[recommendation('related','Another useful article')]});
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/items/huntley-footer')return article;
      if(url.pathname==='/api/site/engagement')return {items:[]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    await visit(page,web.origin+'/items/huntley-footer');
    const footer=page.getByRole('contentinfo',{name:'文章后续阅读'});
    await expect(footer.getByRole('link',{name:'文末打开原文',exact:true})).toHaveCount(0);
    await expect(footer.getByRole('button',{name:/点赞/})).toHaveCount(0);
    await expect(footer.getByText('Geoffrey Huntley',{exact:true})).toHaveCount(0);
    await expect(footer.getByRole('navigation',{name:'文末主题'}).getByRole('link',{name:'MCP',exact:true})).toBeVisible();
    await expect(footer.getByRole('link',{name:'Another useful article',exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:'Geoffrey Huntley',exact:true})).toHaveAttribute('href','/?sourceId=geoffrey-huntley');
    await expect(page.getByRole('link',{name:'打开原文',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'点赞',exact:true})).toHaveCount(1);
  }finally{await browser.close();await web?.stop();}
});

test('search details retain the query, locate visible matches across markup and explain original-only evidence',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  const lead='<p>'+('Unrelated introduction. '.repeat(150))+'</p>';
  const articles=[
    itemDetail({id:'search-visible',title:'Visible evidence',summary:null,intro:null,bodyHtml:lead+'<p id="matched">人工<strong>智能</strong> supports an ag<em>ent</em>.</p><p>agents are different.</p><pre><code class="language-javascript">const agent = 1;</code></pre><p>人工</p><p>智能</p>'+'<p>More reading. '.repeat(90)+'</p>',matches:[{field:'body',language:'original',snippet:'人工智能 supports an agent.'}]}),
    itemDetail({id:'search-original',title:'Agent internals',metadataTranslation:{title:'智能体内部实现',summary:'中文摘要。'},translation:{bodyHtml:'<p>当前显示中文内容。</p>',outline:[],complete:true},matches:[{field:'body',language:'original',snippet:'An agent works here.'}]}),
    itemDetail({id:'search-withdrawn',title:'Withdrawn body',bodyHtml:null,bodyState:{status:'not-permitted',bodyRevision:null,refreshPending:false,issues:[]},matches:[{field:'body',language:'original',snippet:'An agent used to appear here.'}]}),
  ];
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage(articles,url);
      const article=articles.find(item=>url.pathname==='/api/site/items/'+item.id);if(article)return article;
      const viewed=articles.find(item=>url.pathname==='/api/site/items/'+item.id+'/view');if(viewed)return {id:viewed.id,views:1,likes:0,liked:false};
      if(url.pathname==='/api/site/engagement'||url.pathname==='/api/site/categories'||url.pathname==='/api/site/sources')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    await visit(page,web.origin+'/?q='+encodeURIComponent('人工智能 agent'));
    await page.getByRole('link',{name:'Visible evidence',exact:true}).click();
    await expect.poll(()=>new URL(page.url()).searchParams.get('q')).toBe('人工智能 agent');
    const context=page.getByRole('region',{name:'搜索定位',exact:true});
    await expect(context).toContainText('当前页面 3 处匹配');
    assert(await page.evaluate(()=>scrollY)<100,'search entry keeps the article heading in view');
    await context.getByRole('button',{name:'定位到首处匹配',exact:true}).click();
    await expect(page.locator('#matched')).toBeInViewport();assert(await page.evaluate(()=>scrollY)>200);
    await page.getByRole('button',{name:'复制代码',exact:true}).scrollIntoViewIfNeeded();
    await expect(page.locator('pre code')).toHaveClass(/hljs/);
    await expect.poll(()=>page.evaluate(()=>Array.from(CSS.highlights.get('article-search')??[]).map(range=>range.toString()))).toEqual(['人工智能','agent','agent']);
    await page.getByRole('button',{name:'折叠代码',exact:true}).click();await expect(context).toContainText('当前页面 2 处匹配');
    await page.getByRole('button',{name:'展开代码',exact:true}).click();await expect(context).toContainText('当前页面 3 处匹配');
    const position=await page.evaluate(()=>scrollY);await page.goBack();await expect(page.getByRole('searchbox')).toHaveValue('人工智能 agent');
    await expect.poll(()=>page.evaluate(()=>CSS.highlights.has('article-search'))).toBe(false);
    await page.goForward();await expect(context).toContainText('当前页面 3 处匹配');await expect.poll(()=>page.evaluate(()=>scrollY)).toBeCloseTo(position,0);
    await visit(page,web.origin+'/?q=agent');await page.getByRole('link',{name:'智能体内部实现',exact:true}).click();
    await expect(context).toContainText('正文原文');await expect(context).toContainText('当前显示中文译文');
    await expect(context.getByRole('link',{name:'打开搜索命中的原文',exact:true})).toHaveAttribute('href',articles[1]!.links.original);
    await expect(context.getByRole('button')).toHaveCount(0);await expect(page.getByRole('region',{name:'文章正文',exact:true})).not.toContainText('An agent');
    await visit(page,web.origin+'/items/search-withdrawn?q=agent&match=body%3Aoriginal');
    await expect(context).toContainText('当前页面未找到关键词');await expect(page.getByRole('region',{name:'文章正文',exact:true})).toHaveCount(0);
    await visit(page,web.origin+'/items/search-visible?q=Fixture&match=source%3Aoriginal');await context.getByRole('button',{name:'定位到首处匹配',exact:true}).click();
    const source=page.locator('header').getByRole('link',{name:'Fixture',exact:true});await expect(source).toBeFocused();assert.equal(await source.evaluate(link=>link.tabIndex),0);
    await visit(page,web.origin+'/items/search-visible');await expect(context).toHaveCount(0);await expect.poll(()=>page.evaluate(()=>CSS.highlights.has('article-search'))).toBe(false);
  }finally{await browser.close();await web?.stop();}
});

test('image zoom steps start at the displayed size and preserve the viewed center',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  const picture='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3840" height="1600"><rect width="3840" height="1600" fill="white"/><text x="1920" y="800">Center</text></svg>').toString('base64');
  try{
    web=await startWebServer(fakeApi(url=>{if(url.pathname==='/api/site/items/zoom')return itemDetail({id:'zoom',title:'Zoom',bodyHtml:`<img src="${picture}" alt="Wide diagram"><img src="${picture}" alt="Repeated diagram">`});if(url.pathname==='/api/site/engagement')return {items:[]};}));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});await visit(page,web.origin+'/items/zoom');await page.getByRole('button',{name:'查看大图：Wide diagram',exact:true}).click();
    const dialog=page.getByRole('dialog'),image=dialog.getByRole('img'),stage=page.getByRole('region',{name:'可滚动图片',exact:true});
    const geometry=()=>image.evaluate(img=>{const r=img.getBoundingClientRect(),s=img.parentElement!.getBoundingClientRect();return {width:r.width,x:(s.left+s.width/2-r.left)/r.width,y:(s.top+s.height/2-r.top)/r.height};});
    const initial=await geometry();await dialog.getByRole('button',{name:'放大图片',exact:true}).click();
    await expect.poll(async()=>(await geometry()).width/initial.width).toBeCloseTo(1.25,2);
    await expect.poll(async()=>(await geometry()).x).toBeCloseTo(initial.x,2);await expect.poll(async()=>(await geometry()).y).toBeCloseTo(initial.y,2);
    await expect(dialog.getByRole('status',{name:'图片缩放比例',exact:true})).toHaveText(/43%/);
    await dialog.getByRole('button',{name:'放大图片',exact:true}).click();await stage.evaluate(el=>{el.scrollLeft=150;el.scrollTop=30;});
    const panned=await geometry();await dialog.getByRole('button',{name:'放大图片',exact:true}).click();
    await expect.poll(async()=>(await geometry()).x).toBeCloseTo(panned.x,2);await expect.poll(async()=>(await geometry()).y).toBeCloseTo(panned.y,2);
    await dialog.getByRole('button',{name:'缩小图片',exact:true}).click();await expect.poll(async()=>(await geometry()).width).toBeCloseTo(panned.width,0);
    await dialog.getByRole('button',{name:'原尺寸',exact:true}).click();await expect.poll(async()=>(await geometry()).width).toBeCloseTo(3840,0);await expect(dialog.getByRole('status',{name:'图片缩放比例',exact:true})).toHaveText('100%');
    await dialog.getByRole('button',{name:'适应窗口',exact:true}).click();await expect.poll(async()=>(await geometry()).width).toBeCloseTo(initial.width,0);await expect(dialog.getByRole('button',{name:'缩小图片',exact:true})).toBeDisabled();
    await dialog.getByRole('button',{name:'放大图片',exact:true}).click();await dialog.getByRole('button',{name:'下一张',exact:true}).click();
    await expect(dialog).toHaveAttribute('aria-label','图片 2 / 2');await expect(dialog.getByRole('button',{name:'放大图片',exact:true})).toBeEnabled();await expect.poll(async()=>(await geometry()).width).toBeCloseTo(initial.width,0);
    await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'查看大图：Wide diagram',exact:true})).toBeFocused();
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])for(const reducedMotion of ['no-preference','reduce'] as const)test(`image viewer expands from the article and keeps its image and focus until it returns (${engine.name()}, ${reducedMotion})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const picture='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1200"><rect width="2400" height="1200" fill="white"/></svg>').toString('base64');
  try{
    web=await startWebServer(fakeApi(url=>{if(url.pathname==='/api/site/items/image-motion')return itemDetail({id:'image-motion',title:'Image motion',bodyHtml:`<p><img src="${picture}" alt="Motion diagram"></p>`});if(url.pathname==='/api/site/engagement')return {items:[]};}));
    const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion});
    // A cold viewer download can take longer than the entire zoom transition.
    if(reducedMotion==='no-preference')await page.route('**/Lightbox-*.js',async route=>{
      await new Promise(resolve=>setTimeout(resolve,500));
      await route.continue();
    });
    await visit(page,web.origin+'/items/image-motion');
    const source=page.getByRole('button',{name:'查看大图：Motion diagram',exact:true});await source.scrollIntoViewIfNeeded();await source.focus();const origin=(await source.boundingBox())!;
    const opening=await sampleViewerMotion(page,'img[alt="Motion diagram"]');
    const dialog=page.getByRole('dialog'),image=dialog.getByRole('img');await expect(image).toBeVisible();const expanded=(await image.boundingBox())!;
    assert(expanded.width>origin.width+100);
    assert(opening.frames.every(frame=>frame.box||frame.visibleSources.includes('Motion diagram')),'opening keeps an image visible while handing off to the interactive viewer');
    const scaled=({frames,zoomPath}:typeof opening)=>[...frames,...zoomPath].some(({box})=>box&&box.width>origin.width+5&&box.width<expanded.width-5);
    assert.equal(scaled(opening),reducedMotion==='no-preference','only normal motion expands the thumbnail');
    const closing=await sampleViewerMotion(page,'Escape');
    const returning=closing.frames.flatMap(frame=>frame.box?[frame.box.width]:[]);
    assert(returning.every((width,at)=>!at||width<=returning[at-1]!+1),'the expanded image does not flash back after returning to the article');
    assert(closing.frames.every(frame=>frame.box||frame.visibleSources.includes('Motion diagram')),'closing keeps an image visible through the return handoff');
    assert.equal(scaled(closing),reducedMotion==='no-preference','only normal motion shrinks the image');
    if(reducedMotion==='no-preference'){
      const duringReturn=[...closing.zoomPath,...closing.frames.filter(frame=>frame.box)];
      assert(duringReturn.every(frame=>frame.box&&frame.focused),'the image and modal focus remain during the return animation');
    }
    await expect(dialog).toHaveCount(0);await expect(source).toBeVisible();await expect(source).toBeFocused();
    const returned=(await source.boundingBox())!;assert(Math.abs(returned.x-origin.x)<1&&Math.abs(returned.y-origin.y)<1,'returning does not shift the article');
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`image viewer returns a panned image to the current thumbnail when sources repeat (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const picture='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3840" height="1600"><rect width="3840" height="1600" fill="white"/></svg>').toString('base64');
  try{
    web=await startWebServer(fakeApi(url=>{if(url.pathname==='/api/site/items/image-return')return itemDetail({id:'image-return',title:'Image return',bodyHtml:`<div style="display:flex;gap:60px"><img style="width:240px" src="${picture}" alt="First thumbnail"><img style="width:240px" src="${picture}" alt="Second thumbnail"></div>`});if(url.pathname==='/api/site/engagement')return {items:[]};}));
    const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'no-preference'});await visit(page,web.origin+'/items/image-return');
    const first=page.getByRole('button',{name:'查看大图：First thumbnail',exact:true}),second=page.getByRole('button',{name:'查看大图：Second thumbnail',exact:true});
    await first.click();const dialog=page.getByRole('dialog');await dialog.getByRole('button',{name:'下一张',exact:true}).click();await expect(dialog).toHaveAttribute('aria-label','图片 2 / 2');
    await dialog.getByRole('button',{name:'原尺寸',exact:true}).click();const stage=page.getByRole('region',{name:'可滚动图片',exact:true});await stage.evaluate(el=>{el.scrollLeft=330;el.scrollTop=100;});
    const displayed=(await dialog.getByRole('img').boundingBox())!;const target=(await second.boundingBox())!;
    const {zoomPath,frames}=await sampleViewerMotion(page,'[role="dialog"] button[aria-label="关闭"]');
    const firstFrame=zoomPath[0]?.box;assert(firstFrame&&Math.abs(firstFrame.width-displayed.width)<100,'closing starts at the panned scale instead of resetting to fit');
    const duringReturn=[...zoomPath,...frames.filter(frame=>frame.box)];
    assert(duringReturn.every(frame=>frame.focused),'closing retains modal focus when the zoom control becomes disabled');
    assert(duringReturn.every(frame=>frame.visibleSources.includes('First thumbnail')&&!frame.visibleSources.includes('Second thumbnail')),'a switched return restores the earlier thumbnail while only its current target remains hidden');
    const nearTarget=zoomPath.at(-1)?.box;
    assert(nearTarget&&Math.abs(nearTarget.width-target.width)<15&&Math.abs(nearTarget.x-target.x)<15&&Math.abs(nearTarget.y-target.y)<15,'the return ends at the current DOM thumbnail, including when URLs repeat');
    await expect(dialog).toHaveCount(0);await expect(first).toBeVisible();await expect(second).toBeVisible();await expect(first).toBeFocused();
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`image viewer survives interrupted entrances, resize, repeated close and reduced motion (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const picture='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1800" height="1200"><rect width="1800" height="1200" fill="white"/></svg>').toString('base64');
  try{
    web=await startWebServer(fakeApi(url=>{if(url.pathname==='/api/site/items/image-lifecycle')return itemDetail({id:'image-lifecycle',title:'Image lifecycle',bodyHtml:`<img src="${picture}" alt="Lifecycle diagram">`});if(url.pathname==='/api/site/engagement')return {items:[]};}));
    const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'no-preference'});await visit(page,web.origin+'/items/image-lifecycle');
    const source=page.getByRole('button',{name:'查看大图：Lifecycle diagram',exact:true}),dialog=page.getByRole('dialog');
    for(let n=0;n<3;n++){
      await source.click();await page.keyboard.press('Escape');await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);await expect(source).toBeVisible();await expect(source).toBeFocused();
      await expect.poll(()=>page.evaluate(src=>[...document.images].filter(img=>img.src===src).length,picture)).toBe(1);
    }
    await source.click();await dialog.getByRole('button',{name:'原尺寸',exact:true}).click();
    await page.setViewportSize({width:1100,height:800});await expect(dialog).toBeVisible();
    await dialog.getByRole('button',{name:'适应窗口',exact:true}).click();
    await page.waitForTimeout(380);await expect(dialog.getByRole('img')).toBeVisible();
    await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(source).toBeVisible();
    await page.emulateMedia({reducedMotion:'reduce'});await source.press('Enter');
    await expect(dialog.getByRole('button',{name:'原尺寸',exact:true})).toBeEnabled();
    await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(source).toBeFocused();
  }finally{await browser.close();await web?.stop();}
});

test('image viewer fades when the current thumbnail is outside the viewport and releases a replaced article',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  const picture='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="800"><rect width="1600" height="800" fill="white"/></svg>').toString('base64');
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/items/image-offscreen')return itemDetail({id:'image-offscreen',title:'Offscreen image',bodyHtml:`<img src="${picture}" alt="Visible diagram"><div style="height:2200px"></div><img src="${picture}" alt="Distant diagram">`});
      if(url.pathname==='/api/site/items/replacement')return itemDetail({id:'replacement',title:'Replacement article',bodyHtml:'<p>New article content.</p>'});
      if(url.pathname==='/api/site/engagement')return {items:[]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'no-preference'});await visit(page,web.origin+'/items/image-offscreen');
    const source=page.getByRole('button',{name:'查看大图：Visible diagram',exact:true}),dialog=page.getByRole('dialog');
    await source.click();await dialog.getByRole('button',{name:'下一张',exact:true}).click();const before=(await dialog.getByRole('img').boundingBox())!,scroll=await page.evaluate(()=>scrollY);
    const {frames:closing}=await sampleViewerMotion(page,'[role="dialog"] button[aria-label="关闭"]');
    assert(closing.filter(frame=>frame.box).every(frame=>Math.abs(frame.box!.width-before.width)<1),'an offscreen return fades in place instead of flying through the article');
    await expect(dialog).toHaveCount(0);assert.equal(await page.evaluate(()=>scrollY),scroll);await expect(source).toBeVisible();
    await source.click();await dialog.getByRole('button',{name:'原尺寸',exact:true}).click();
    await page.evaluate(()=>{void (globalThis as unknown as {__reactRouterDataRouter:{navigate:(path:string)=>Promise<void>}}).__reactRouterDataRouter.navigate('/items/replacement');});
    await expect(page.getByRole('heading',{name:'Replacement article',exact:true})).toBeVisible();await expect(dialog).toHaveCount(0);
    await expect.poll(()=>page.evaluate(src=>[...document.images].filter(img=>img.src===src).length,picture)).toBe(0);
  }finally{await browser.close();await web?.stop();}
});

test('image viewer releases its source listeners after every close',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  const picture='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1800" height="900"><rect width="1800" height="900" fill="white"/></svg>').toString('base64');
  try{
    web=await startWebServer(fakeApi(url=>{if(url.pathname==='/api/site/items/image-listeners')return itemDetail({id:'image-listeners',title:'Listener cleanup',bodyHtml:`<img src="${picture}" alt="Listener diagram">`});if(url.pathname==='/api/site/engagement')return {items:[]};}));
    const page=await browser.newPage({viewport:{width:1440,height:1000}});await visit(page,web.origin+'/items/image-listeners');
    const cdp=await page.context().newCDPSession(page);
    const countListeners=async()=>{
      const {result}=await cdp.send('Runtime.evaluate',{expression:'document.querySelector(\'img[alt="Listener diagram"]\')'});
      const {listeners}=await cdp.send('DOMDebugger.getEventListeners',{objectId:result.objectId!});
      await cdp.send('Runtime.releaseObject',{objectId:result.objectId!});
      return listeners.filter(listener=>listener.type==='medium-zoom:close'||listener.type==='medium-zoom:closed').length;
    };
    const source=page.getByRole('button',{name:'查看大图：Listener diagram',exact:true});assert.equal(await countListeners(),0);
    for(let n=0;n<3;n++){
      await source.click();const dialog=page.getByRole('dialog');await dialog.getByRole('button',{name:'原尺寸',exact:true}).click();
      await dialog.getByRole('button',{name:'关闭',exact:true}).click();await expect(dialog).toHaveCount(0);
      assert.equal(await countListeners(),0,'completed sessions release their source event listeners');
    }
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`mixed-language search keeps hidden original evidence when the translation also matches (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const article=itemDetail({id:'mixed-search',title:'Mixed evidence',translation:{bodyHtml:'<p>AI 可以帮助完成任务。</p>',outline:[],complete:true},matches:[{field:'body',language:'translation',snippet:'AI 可以帮助完成任务。'},{field:'body',language:'original',snippet:'The foobar technique.'}]});
  try{
    web=await startWebServer(fakeApi(url=>{if(url.pathname==='/api/site/articles')return readerPage([article],url);if(url.pathname==='/api/site/items/'+article.id)return article;if(['/api/site/engagement','/api/site/categories','/api/site/sources'].includes(url.pathname))return {items:[]};if(url.pathname==='/api/site/topics')return {topics:[]};}));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});await visit(page,web.origin+'/?q=AI+foobar');await page.getByRole('link',{name:article.title,exact:true}).click();
    const context=page.getByRole('region',{name:'搜索定位',exact:true});await expect(context).toContainText('当前页面 1 处匹配');await expect(context).toContainText('正文原文');await expect(context.getByRole('link',{name:'打开搜索命中的原文',exact:true})).toBeVisible();
    await expect(page.getByRole('region',{name:'文章正文',exact:true})).not.toContainText('foobar');
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`search location reveals a match at the far end of a scrolling code line (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const article=itemDetail({id:'wide-search',title:'Wide code',bodyHtml:'<pre><code class="language-text">'+('prefix '.repeat(150))+'needle</code></pre>'});
  try{
    web=await startWebServer(fakeApi(url=>{if(url.pathname==='/api/site/items/'+article.id)return article;if(url.pathname==='/api/site/engagement')return {items:[]};}));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});await visit(page,web.origin+'/items/wide-search?q=needle&match=body%3Aoriginal');
    const wrap=page.getByRole('button',{name:'代码自动换行',exact:true});await expect(wrap).toHaveAttribute('aria-pressed','true');await wrap.click();
    const pre=page.locator('pre');assert.equal(await pre.evaluate(el=>el.scrollLeft),0);await page.getByRole('button',{name:'定位到首处匹配',exact:true}).click();
    await expect.poll(()=>pre.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
    const visible=await page.evaluate(()=>{const match=Array.from(CSS.highlights.get('article-search')??[])[0];if(!(match instanceof Range))return false;const r=match.getBoundingClientRect(),p=document.querySelector('pre')!.getBoundingClientRect();return r.left>=p.left&&r.right<=p.right;});assert(visible,'the complete matched word is inside the horizontal viewport');
  }finally{await browser.close();await web?.stop();}
});

test('desktop floating reading tools leave the outline and pagination clickable',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  const outline=Array.from({length:24},(_,n)=>({id:'sec-'+(n+1),text:'Section '+(n+1),level:n%4===1?3:2}));
  const article=itemDetail({id:'tool-clearance',title:'Tool clearance',outline,bodyHtml:outline.map(entry=>`<h${entry.level} id="${entry.id}">${entry.text}</h${entry.level}><p>${'Article paragraph. '.repeat(80)}</p>`).join('')});
  const articles=Array.from({length:60},(_,n)=>feedItem({id:'article-'+n,title:'Article '+n}));
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/items/tool-clearance')return article;
      if(url.pathname==='/api/site/articles')return readerPage(articles,url);
      if(url.pathname==='/api/site/categories'||url.pathname==='/api/site/sources')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
      if(url.pathname==='/api/site/engagement')return {items:[]};
      if(url.pathname==='/api/auth/session')return {authenticated:false};
    }));
    const page=await browser.newPage({viewport:{width:1280,height:900},reducedMotion:'reduce'});await visit(page,web.origin+'/items/tool-clearance');
    for(const width of [720,800,1024,1280,1366,1440]){
      await page.setViewportSize({width,height:900});await page.evaluate(()=>scrollTo(0,1500));
      const nav=page.getByRole('navigation',{name:'本文目录',exact:true});
      const bodyBox=await page.getByRole('region',{name:'文章正文',exact:true}).boundingBox(),toolBox=await page.getByLabel('阅读设置',{exact:true}).boundingBox();
      assert(bodyBox&&toolBox&&bodyBox.x+bodyBox.width+8<=toolBox.x,'body leaves a separate column for floating tools at '+width);
      if(await nav.isVisible()){const navBox=await nav.boundingBox();assert(navBox&&toolBox&&navBox.x+navBox.width+8<=toolBox.x,'outline leaves a separate column for floating tools');await nav.getByRole('link',{name:'Section 20',exact:true}).click({trial:true,timeout:1500});}
    }
    await page.getByLabel('阅读设置',{exact:true}).click();await page.getByRole('group',{name:'正文宽度',exact:true}).getByRole('radio',{name:'宽',exact:true}).check();await page.keyboard.press('Escape');
    await page.setViewportSize({width:1920,height:900});
    await page.getByRole('navigation',{name:'本文目录',exact:true}).getByRole('link',{name:'Section 20',exact:true}).click({trial:true,timeout:1500});
    await page.setViewportSize({width:1280,height:900});await visit(page,web.origin+'/');await page.evaluate(()=>scrollTo(0,1400));
    const search=page.getByRole('searchbox'),searchBox=await search.boundingBox();
    assert(searchBox&&searchBox.y>=0&&searchBox.y<100,'search remains available while browsing the middle of the list');
    const date=page.locator('summary').filter({hasText:'不限日期'});await date.click();
    await page.getByRole('button',{name:'应用日期',exact:true}).click({trial:true});
    await page.keyboard.press('Escape');await expect(date).toBeFocused();
    const entry=page.getByRole('link',{name:'Article 10',exact:true});
    await page.locator('main article').nth(9).getByRole('link',{name:'Fixture',exact:true}).evaluate(link=>link.focus({preventScroll:true}));
    await entry.evaluate(link=>scrollBy(0,link.getBoundingClientRect().top-12));await page.keyboard.press('Tab');
    await expect(entry).toBeFocused();
    await expect.poll(async()=>{
      const target=await entry.boundingBox(),toolbar=await page.getByRole('group',{name:'文章检索工具',exact:true}).boundingBox();
      return target&&toolbar?target.y-toolbar.y-toolbar.height:-1;
    }).toBeGreaterThanOrEqual(0);
    await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
    await page.getByRole('combobox',{name:'每页篇数',exact:true}).click({trial:true,timeout:1500});
  }finally{await browser.close();await web?.stop();}
});

test('anonymous article navigation uses one quiet session probe and the viewer can enlarge and pan figures',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,me=0,probes=0;
  const picture='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="658" height="1200"><rect width="658" height="1200" fill="white"/><text x="10" y="50">Technical diagram</text></svg>').toString('base64');
  try{
    web=await startWebServer(fakeApi((url,res)=>{
      if(/^\/api\/site\/items\/(?:first|second)$/.test(url.pathname))return itemDetail({id:url.pathname.split('/').at(-1)!,title:'Image reading',bodyHtml:`<p><img src="${picture}" alt="Tall diagram"></p>`});
      if(url.pathname==='/api/site/articles')return readerPage([feedItem({id:'first',title:'First article'}),feedItem({id:'second',title:'Second article'})],url);
      if(url.pathname==='/api/site/categories'||url.pathname==='/api/site/sources')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
      if(url.pathname==='/api/auth/session'){probes++;return {authenticated:false};}
      if(url.pathname==='/api/admin/me'){me++;res.statusCode=401;return {};}
      if(url.pathname==='/api/site/engagement')return {items:[]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900}});await visit(page,web.origin+'/');await page.getByRole('link',{name:'First article',exact:true}).click();await page.waitForLoadState('networkidle');
    await page.goBack();await page.getByRole('link',{name:'Second article',exact:true}).click();await page.waitForLoadState('networkidle');assert.equal(me,0);assert.equal(probes,1);
    await page.getByRole('button',{name:'查看大图：Tall diagram',exact:true}).click();
    const image=page.getByRole('dialog').getByRole('img'),before=await image.boundingBox();
    await page.getByRole('button',{name:'放大图片',exact:true}).click();
    await expect.poll(async()=>(await image.boundingBox())!.height).toBeGreaterThan(before!.height+100);
    const stage=page.getByRole('region',{name:'可滚动图片',exact:true});await expect(stage).toHaveAttribute('tabindex','0');
    const box=(await stage.boundingBox())!;await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2,box.y+box.height/2-120,{steps:6});await page.mouse.up();await expect.poll(()=>stage.evaluate(element=>element.scrollTop)).toBeGreaterThan(80);
    await page.getByRole('button',{name:'原尺寸',exact:true}).click();await expect.poll(()=>image.evaluate((element:HTMLImageElement)=>Math.abs(element.getBoundingClientRect().width-element.naturalWidth))).toBeLessThan(1);
    await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'查看大图：Tall diagram',exact:true})).toBeFocused();
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`saved small figure legends remain inline and ordinary illustrations retain the viewer (${engine.name()})`,async()=>{
  const picture=(size:number)=>'data:image/svg+xml;base64,'+Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle cx="${size/2}" cy="${size/2}" r="${size/3}"/></svg>`).toString('base64');
  const article=itemDetail({id:'inline-legend',title:'Inline legend',bodyHtml:`<figure><p><span id="legend-label"><img src="${picture(10)}" alt="Legend dot">Completed tasks</span></p></figure><p><img src="${picture(320)}" alt="Ordinary illustration"></p>`});
  const browser=await engine.launch();let web:WebServer|undefined;
  try{
    web=await startWebServer(fakeApi(url=>{if(url.pathname==='/api/site/items/'+article.id)return article;if(url.pathname==='/api/site/engagement')return {items:[]};}));
    const page=await browser.newPage({viewport:{width:1440,height:900}});await visit(page,web.origin+'/items/'+article.id);
    const dot=page.getByRole('img',{name:'Legend dot',exact:true});await expect.poll(()=>dot.evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(10);
    await expect.poll(()=>dot.evaluate(img=>Math.abs(img.getBoundingClientRect().left-img.parentElement!.getBoundingClientRect().left))).toBeLessThan(3);
    await expect(page.getByRole('button',{name:'查看大图：Legend dot'})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'查看大图：Ordinary illustration'})).toBeVisible();
  }finally{await browser.close();await web?.stop();}
});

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

for(const engine of [chromium,webkit])test(`not-found recovery searches public articles without stale filters (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const article=feedItem({id:'recovered-result',title:'找到的技术文章'});
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage([article],url);
      if(url.pathname==='/api/site/categories'||url.pathname==='/api/site/sources')return {items:[]};
      if(url.pathname==='/api/site/topics')return {groups:[],topics:[]};
      if(url.pathname==='/api/site/engagement')return {items:[{id:article.id,views:0,likes:0,liked:false}]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    const missing=web.origin+'/items/missing?q=old&category=stale&page=8';
    const response=await page.goto(missing);assert.equal(response!.status(),404);
    assert.match(response!.headers()['cache-control']!,/no-store/);
    await page.waitForFunction(()=>(globalThis as {__reactRouterDataRouter?:{state:{initialized:boolean}}}).__reactRouterDataRouter?.state.initialized);
    const input=page.getByRole('searchbox',{name:'搜索文章',exact:true});
    await input.fill('  Agent 中文 & tools  ');await expect(page).toHaveURL(missing);
    await input.press('Enter');
    await expect(page).toHaveURL(web.origin+'/?'+new URLSearchParams({q:'Agent 中文 & tools'}));
    await expect(page.getByRole('searchbox')).toHaveValue('Agent 中文 & tools');
    await expect(page.getByRole('link',{name:article.title,exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'点赞',exact:true})).toBeEnabled();

    await visit(page,web.origin+'/does-not-exist');
    await page.getByRole('searchbox',{name:'搜索文章',exact:true}).fill('模型评测');
    await page.getByRole('search').getByRole('button',{name:'搜索',exact:true}).click();
    await expect(page).toHaveURL(web.origin+'/?'+new URLSearchParams({q:'模型评测'}));
    await expect(page.getByRole('link',{name:article.title,exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'点赞',exact:true})).toBeEnabled();

    await visit(page,missing);
    const main=page.getByRole('main');
    await expect(main.getByRole('link',{name:'给我们发邮件',exact:true})).toHaveAttribute('href','mailto:qin2522362171@gmail.com');
    await main.getByRole('link',{name:'探索主题',exact:true}).focus();await page.keyboard.press('Enter');
    await expect(page).toHaveURL(web.origin+'/explore');
    await expect(page.getByRole('heading',{level:1,name:'探索',exact:true})).toBeVisible();
    await visit(page,missing);await page.getByRole('main').getByRole('link',{name:'浏览全部文章',exact:true}).click();
    await expect(page).toHaveURL(web.origin+'/');
    await expect(page.getByRole('link',{name:article.title,exact:true})).toBeVisible();
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`not-found search keeps its draft while the reader pauses (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  try{
    web=await startWebServer(fakeApi(url=>url.pathname==='/api/site/articles'?readerPage([],url):undefined));
    const page=await browser.newPage();await page.clock.install();
    await visit(page,web.origin+'/does-not-exist');const input=page.getByRole('searchbox',{name:'搜索文章'});
    await input.fill('尚未提交');await page.clock.fastForward(30000);
    await expect(page).toHaveURL(web.origin+'/does-not-exist');await expect(input).toHaveValue('尚未提交');
    await input.press('Enter');await expect(page).toHaveURL(web.origin+'/?'+new URLSearchParams({q:'尚未提交'}));
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`not-found idle redirect stops for pending document navigation (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,release=()=>{},begun=()=>{},releaseExplore=()=>{},begunExplore=()=>{},holdExplore=false,plainHomeReads=0;
  const pending=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>begun=resolve);
  const pendingExplore=new Promise<void>(resolve=>releaseExplore=resolve),startedExplore=new Promise<void>(resolve=>begunExplore=resolve);
  const article=feedItem({id:'idle-search',title:'等待后找到的文章'});
  try{
    web=await startWebServer(fakeApi(async(url,res)=>{
      if(url.pathname==='/api/site/articles'){
        if(url.searchParams.get('q')==='wait'){begun();await pending;}
        else plainHomeReads++;
        return readerPage([article],url);
      }
      if(holdExplore&&(url.pathname==='/api/site/sources'||url.pathname==='/api/site/topics')){begunExplore();await pendingExplore;}
      if(url.pathname==='/api/site/categories'||url.pathname==='/api/site/sources')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
      if(url.pathname==='/api/site/engagement')return {items:[{id:article.id,views:0,likes:0,liked:false}]};
      if(url.pathname==='/api/site/items/unavailable'){res.statusCode=500;return {};}
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    await visit(page,web.origin+'/does-not-exist');await expect(page.getByRole('timer')).toHaveCount(0);
    const input=page.getByRole('searchbox',{name:'搜索文章',exact:true});await input.fill('wait');
    let submitError:unknown;const submitting=input.press('Enter').catch(error=>{submitError=error;});await started;
    // Clock commands can stall during native document navigation; observe the real timeout instead.
    await new Promise(resolve=>setTimeout(resolve,9000));assert.equal(plainHomeReads,0,'waiting for a search must not trigger an idle navigation');
    release();await submitting;assert.equal(submitError,undefined);
    await expect(page).toHaveURL(web.origin+'/?q=wait');await expect(page.getByRole('link',{name:article.title,exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'点赞',exact:true})).toBeEnabled();

    await visit(page,web.origin+'/does-not-exist');await expect(page.getByRole('timer')).toHaveCount(0);
    holdExplore=true;let clickError:unknown;
    const clicking=page.getByRole('main').getByRole('link',{name:'探索主题',exact:true}).click().catch(error=>{clickError=error;});await startedExplore;
    await new Promise(resolve=>setTimeout(resolve,9000));assert.equal(plainHomeReads,0,'waiting for a recovery link must not trigger an idle navigation');
    releaseExplore();await clicking;assert.equal(clickError,undefined);
    await expect(page).toHaveURL(web.origin+'/explore');await expect(page.getByRole('heading',{level:1,name:'探索',exact:true})).toBeVisible();
  }finally{release();releaseExplore();await browser.close();await web?.stop();}
});

for (const engine of [chromium, webkit]) test(`desktop sidebar keeps navigation and options available when collapsed (${engine.name()})`, async () => {
  const browser = await engine.launch();
  let web: WebServer | undefined;
  const version = "2026-10-27T08:00";
  let feedbackRequests = 0;
  let feedbackBody = "";
  let releaseFeedback!: () => void;
  const pendingFeedback = new Promise<void>(resolve => { releaseFeedback = resolve; });
  try {
    web = await startWebServer(fakeApi(async (url, res, req) => {
      if (url.pathname === "/api/site/articles") return readerPage([], url);
      if (url.pathname === "/api/site/categories") return { items: [{ id: "coding", name: "AI 编程" }] };
      if (url.pathname === "/api/site/sources") return { items: [] };
      if (url.pathname === "/api/site/topics") return { topics: [] };
      if (url.pathname === "/api/site/meta") return { changelogVersion: version };
      if (url.pathname === "/api/site/changelog") return {
        latestVersion: version,
        releases: [{ date: "2026-10-27", time: "08:00", kind: "公告", title: "本机开发版", body: ["测试更新内容"] }],
      };
      if (url.pathname === "/api/site/feedback" && req.method === "POST") {
        feedbackRequests++;
        for await (const chunk of req) feedbackBody += chunk;
        if (feedbackRequests === 1) await pendingFeedback;
        res.statusCode = feedbackRequests === 1 ? 429 : 201;
        return feedbackRequests === 1 ? { detail: "请稍后再试" } : { id: 42 };
      }
      if (url.pathname.startsWith("/api/admin/")) {
        res.statusCode = 401;
        return { code: "unauthorized" };
      }
      if (url.pathname === "/api/auth/login") {
        res.writeHead(302, { Location: "/admin/login?" + url.searchParams });
        return res.end();
      }
    }));
    const page = await browser.newPage({ viewport: { width: 1280, height: 500 }, colorScheme: "light", reducedMotion: "reduce" });
    const url = web.origin + "/?category=coding";
    await visit(page, url);
    const sidebar = page.locator("aside").first();
    const primary = sidebar.getByRole("navigation", { name: "主导航", exact: true });
    const categories = sidebar.getByRole("navigation", { name: "文章类别", exact: true });
    const explore = primary.getByRole("link", { name: "探索", exact: true });
    const category = categories.getByRole("link", { name: "AI 编程", exact: true });
    const width = () => sidebar.evaluate(el => el.getBoundingClientRect().width);
    const exploreTop = () => explore.evaluate(el => el.getBoundingClientRect().top);
    await expect(primary.getByRole("link", { name: "文章", exact: true })).toHaveAttribute("aria-current", "page");
    assert(await exploreTop() < await category.evaluate(el => el.getBoundingClientRect().top));
    const top = await exploreTop();
    const categoryToggle = sidebar.getByRole("button", { name: /^类别/ });
    await categoryToggle.click();
    await expect(categories).toBeHidden();
    assert.equal(await exploreTop(), top);
    await categoryToggle.click();

    const widthHandle = sidebar.getByRole("separator", { name: "调整侧栏宽度" });
    const initial = await width();
    await widthHandle.press("ArrowRight");
    assert(await width() > initial);
    const expandedWidth = await width();
    await sidebar.getByRole("button", { name: "收起侧栏", exact: true }).click();
    assert(await width() < initial);
    await expect(categories).toBeHidden();
    await expect(explore).toBeVisible();

    const trigger = sidebar.getByRole("button", { name: "我的", exact: true });
    const options = sidebar.getByRole("region", { name: "我的选项" });
    await expect(options).toBeHidden();
    await trigger.press("Enter");
    await expect(options).toBeInViewport({ ratio: 1 });
    assert((await options.boundingBox())!.y < (await trigger.boundingBox())!.y);
    await page.keyboard.press("Tab");
    await expect(options.getByRole("link", { name: "后台管理" })).toBeFocused();
    await expect(options.getByRole("radiogroup", { name: "外观" })).toHaveCount(0);
    await expect(options.getByRole("combobox", { name: "字体" })).toHaveCount(0);
    for (const [name, href] of [["后台管理", "/admin/reader"], ["关于", "/about"], ["更新日志", "/changelog"], ["反馈", "/feedback"]]) {
      await expect(options.getByRole("link", { name, exact: true })).toHaveAttribute("href", href!);
    }
    await page.keyboard.press("Escape");
    await expect(options).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await page.getByRole("searchbox", { name: "搜索文章" }).click();
    await expect(options).toBeHidden();

    await sidebar.getByRole("button", { name: "展开侧栏", exact: true }).click();
    assert.equal(await width(), expandedWidth);
    await expect(category).toHaveAttribute("aria-current", "page");
    await trigger.click();
    await options.getByRole("link", { name: "关于", exact: true }).click();
    const about = page.getByRole("dialog", { name: /关于/ });
    await expect(about).toContainText("原文版权归各来源所有");
    await expect(options).toBeHidden();
    await expect(page).toHaveURL(url);
    await page.keyboard.press("Escape");
    await expect(about).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.click();
    const changelogLink = options.getByRole("link", { name: "更新日志", exact: true });
    await expect(changelogLink).toHaveAccessibleDescription("有新的更新");
    await changelogLink.click();
    const changelog = page.getByRole("dialog", { name: "更新日志" });
    await expect(changelog).toContainText("测试更新内容");
    await changelog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(changelog).toBeHidden();
    await expect(trigger).not.toHaveAccessibleDescription("有新的更新");
    await expect(page).toHaveURL(url);
    const openFeedback = async () => {
      await trigger.click();
      await options.getByRole("link", { name: "反馈", exact: true }).click();
    };
    await openFeedback();
    const feedback = page.getByRole("dialog", { name: "反馈", exact: true });
    const message = feedback.getByRole("textbox", { name: "想说点什么？" });
    const screenshot = feedback.getByRole("img", { name: "截图预览" });
    await message.fill("弹窗反馈草稿");
    await feedback.locator("input[type=file]").setInputFiles({ name: "feedback.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64") });
    await page.keyboard.press("Escape");
    await openFeedback();
    await expect(message).toHaveValue("弹窗反馈草稿");
    await expect(screenshot).toBeVisible();
    await feedback.getByRole("button", { name: "发送反馈" }).click();
    await expect.poll(() => feedbackRequests).toBe(1);
    await page.keyboard.press("Escape");
    await openFeedback();
    await expect(feedback.getByRole("button", { name: "发送反馈" })).toBeDisabled();
    await expect(screenshot).toBeVisible();
    releaseFeedback();
    await expect(feedback.getByRole("alert")).toContainText("请稍后再试");
    await expect(message).toHaveValue("弹窗反馈草稿");
    await feedback.getByRole("button", { name: "发送反馈" }).click();
    await expect(feedback).toContainText("#42");
    assert.equal(feedbackRequests, 2);
    assert(feedbackBody.includes(url));
    assert(feedbackBody.includes('filename="feedback.png"'));
    await page.keyboard.press("Escape");
    await expect(feedback).toBeHidden();
    await expect(page).toHaveURL(url);
    await trigger.click();
    await options.getByRole("link", { name: "后台管理", exact: true }).click();
    await expect(page).toHaveURL(web.origin + "/admin/login?return=%2Fadmin%2Freader");
    await expect(page.getByLabel("管理员密码")).toBeVisible();
    await visit(page, web.origin + "/more");
    await page.getByRole("link", { name: /^站主私人书库/ }).click();
    await expect(page).toHaveURL(web.origin + "/admin/login?return=%2Fadmin%2Freader");
  } finally {
    releaseFeedback();
    await browser.close();
    await web?.stop();
  }
});

for(const engine of [chromium,webkit])test(`global categories persist and browser history restores complete list and article positions (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const article=itemDetail({id:'history-article',title:'History article',category:'coding',bodyHtml:'<pre><code>const value = 1;</code></pre>'.repeat(3)+'<p>'+('Long article paragraph.</p><p>'.repeat(100))+'</p>'});
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage(Array.from({length:100},(_,i)=>feedItem({id:i===65?article.id:'history-'+i,title:i===65?article.title:'Article '+i})),url);
      if(url.pathname==='/api/site/items/'+article.id)return article;
      if(url.pathname==='/api/site/engagement')return {items:(url.searchParams.get('ids')??'').split(',').map(id=>({id,views:0,likes:0,liked:false}))};
      if(url.pathname==='/api/site/items/'+article.id+'/view')return {id:article.id,views:1,likes:0,liked:false};
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI 编程'}]};
      if(url.pathname==='/api/site/sources')return {items:[{id:'source',name:'Source',url:null,description:null,articles:40,fulltext:false}]};
      if(url.pathname==='/api/site/topics')return {groups:[],topics:[{slug:'topic',name:'Topic',group:'field',definition:'',brand:null,total:40,recent:1,indexable:true,latest:null}]};
    }));
    const context=await browser.newContext({viewport:{width:1440,height:900}}),page=await context.newPage();
    const list=web.origin+'/?q=tools&category=coding&topic=topic&sourceId=source&from=2026-10-01&to=2026-10-28&page=2&limit=50';await visit(page,list);
    const sidebar=page.locator('aside').first(),toggle=sidebar.getByRole('button',{name:/^类别/});await expect(toggle).toHaveAttribute('aria-expanded','true');
    await toggle.click();await expect(toggle).toHaveText('类别 · AI 编程');await toggle.click();
    const entry=page.getByRole('link',{name:article.title,exact:true});await entry.scrollIntoViewIfNeeded();const listY=await page.evaluate(()=>scrollY);assert(listY>500);
    await entry.click();await expect(page).toHaveURL(/items\/history-article/);await expect(sidebar.getByRole('link',{name:'AI 编程',exact:true})).toHaveAttribute('aria-current','page');await expect(page.getByRole('heading',{level:1,name:article.title,exact:true})).toBeFocused();
    await expect(page.locator('main').getByRole('link',{name:'文章',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:/返回文章/})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'复制代码',exact:true})).toHaveCount(3);await page.evaluate(()=>scrollTo(0,800));const articleY=await page.evaluate(()=>scrollY);await page.goBack();await expect(page).toHaveURL(list);await expect.poll(()=>page.evaluate(()=>scrollY)).toBeCloseTo(listY,0);
    await expect(page.getByRole('searchbox')).toHaveValue('tools');await expect(page.getByLabel('来源',{exact:true})).toHaveValue('source');await expect(entry).toBeFocused();
    await page.goForward();await expect.poll(()=>page.evaluate(()=>scrollY)).toBeCloseTo(articleY,0);
    await toggle.click();await expect(toggle).toHaveAttribute('aria-expanded','false');await expect(toggle).toHaveText('类别 · AI 编程');await sidebar.getByRole('link',{name:'探索',exact:true}).click();await expect(page).toHaveURL(web.origin+'/explore');await expect(page.getByRole('heading',{level:1,name:'探索',exact:true})).toBeVisible();await expect(toggle).toHaveAttribute('aria-expanded','false');await expect(toggle).toHaveText('类别');
    await page.reload();await expect(toggle).toHaveAttribute('aria-expanded','false');await toggle.click();await expect(sidebar.getByRole('link',{name:'AI 编程',exact:true})).not.toHaveAttribute('aria-current','page');
    const fresh=await context.newPage();await visit(fresh,web.origin+'/more');await expect(fresh.locator('aside').first().getByRole('button',{name:'类别',exact:true})).toHaveAttribute('aria-expanded','true');
    const fallback=await browser.newContext({viewport:{width:390,height:667},reducedMotion:'reduce'});await fallback.addInitScript(()=>Object.defineProperty(document,'startViewTransition',{value:undefined}));
    const plain=await fallback.newPage();await visit(plain,list);const originalLink=plain.getByRole('link',{name:article.title,exact:true});await originalLink.focus();await originalLink.press('Enter');
    await expect(plain.getByRole('heading',{level:1,name:article.title,exact:true})).toBeFocused();await plain.getByRole('button',{name:'开启专注模式',exact:true}).click();await expect(plain.getByRole('button',{name:'退出专注模式',exact:true})).toHaveAttribute('aria-pressed','true');
    await plain.getByRole('button',{name:'退出专注模式',exact:true}).click();await plain.goBack();await expect(plain).toHaveURL(list);await expect(originalLink).toBeFocused();await fallback.close();
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`anonymous likes persist with failure feedback and only visible details report views (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,liked=false,views=0,failLike=false,releaseView:(()=>void)|undefined;
  const article=itemDetail({id:'engagement-ui',title:'Interactive article'}),stats=()=>({id:article.id,views,likes:liked?1:0,liked});
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/articles')return readerPage([article],url);
      if(url.pathname==='/api/site/items/engagement-ui')return article;
      if(['/api/site/categories','/api/site/sources'].includes(url.pathname))return {items:[]};
      if(url.pathname==='/api/site/topics')return {groups:[],topics:[]};
      if(url.pathname==='/api/site/engagement'){res.setHeader('Set-Cookie','reader_visitor=test; Path=/; HttpOnly; SameSite=Lax');return {items:[stats()]};}
      if(url.pathname==='/api/site/items/engagement-ui/like'){
        assert.match(req.headers.cookie??'',/reader_visitor=test/);assert.equal(req.headers.origin,web!.origin);
        if(failLike){res.statusCode=503;return {};}
        liked=req.method==='PUT';return stats();
      }
      if(url.pathname==='/api/site/items/engagement-ui/view'){
        const snapshot=stats();await new Promise<void>(resolve=>{releaseView=resolve;});views++;return {...snapshot,views};
      }
    }));
    const page=await browser.newPage();await visit(page,web.origin+'/');
    await expect(page.getByRole('button',{name:'点赞',exact:true})).toBeEnabled();assert.equal(views,0);
    const heart=(await page.getByRole('button',{name:'点赞',exact:true}).locator('svg').boundingBox())!;
    await page.mouse.click(heart.x-6,heart.y+heart.height/2);
    await expect(page).toHaveURL(web.origin+'/');await expect(page.getByRole('button',{name:'取消点赞',exact:true})).toHaveText('1');
    await page.reload();await expect(page.getByRole('button',{name:'取消点赞',exact:true})).toHaveAttribute('aria-pressed','true');assert.equal(views,0);
    failLike=true;await page.getByRole('button',{name:'取消点赞',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'点赞未能保存'})).toBeVisible();await expect(page.getByRole('button',{name:'取消点赞',exact:true})).toHaveText('1');
    failLike=false;await page.getByRole('button',{name:'取消点赞',exact:true}).click();await expect(page.getByRole('button',{name:'点赞',exact:true})).toHaveText('');
    await page.addInitScript(()=>Object.defineProperty(document,'visibilityState',{value:'hidden',configurable:true}));
    await visit(page,web.origin+'/items/engagement-ui');await expect(page.getByRole('button',{name:'点赞',exact:true})).toBeVisible();assert.equal(releaseView,undefined);
    await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{value:'visible',configurable:true});document.dispatchEvent(new Event('visibilitychange'));});
    await expect.poll(()=>!!releaseView).toBe(true);
    await page.getByRole('button',{name:'点赞',exact:true}).click();await expect(page.getByRole('button',{name:'取消点赞',exact:true})).toHaveText('1');
    releaseView!();await expect(page.getByText('阅读 1',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'取消点赞',exact:true})).toHaveText('1');
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));assert.equal(views,1);
  }finally{releaseView?.();await browser.close();await web?.stop();}
});

test('a failed view stays in the article header and can be retried independently of likes',async()=>{
  const article=itemDetail({id:'retry-view',title:'阅读统计重试',engagement:{views:3,likes:0}});
  let views=0,liked=false;
  const stats=()=>({id:article.id,views:3,likes:liked?1:0,liked});
  const web=await startWebServer(fakeApi((url,res)=>{
    if(url.pathname==='/api/site/items/'+article.id)return article;
    if(url.pathname==='/api/site/engagement')return {items:[stats()]};
    if(url.pathname.endsWith('/like')){liked=true;return stats();}
    if(url.pathname.endsWith('/view')){
      if(++views===1){res.statusCode=503;return {};}
      return {...stats(),views:4};
    }
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();await visit(page,web.origin+'/items/'+article.id);
    const header=page.locator('article header'),retry=header.getByRole('button',{name:'重试更新阅读数'});
    await expect(retry).toBeVisible();await expect(header.getByText('阅读 3',{exact:true})).toBeVisible();
    await header.getByRole('button',{name:'点赞',exact:true}).click();
    await expect.poll(()=>liked).toBe(true);await expect(retry).toBeVisible();
    await retry.press('Enter');await expect(header.getByText('阅读 4',{exact:true})).toBeVisible();
    await expect(retry).toHaveCount(0);await expect(header.getByRole('button',{name:'取消点赞'})).toHaveText('1');
    assert.equal(views,2);
  }finally{await browser.close();await web.stop();}
});

test('simultaneous first tabs establish one anonymous browser identity',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined,minted=0,releaseFirst:(()=>void)|undefined;
  const article=feedItem({id:'two-tabs',title:'Two tabs'});
  try{
    web=await startWebServer(fakeApi(async(url,res,req)=>{
      if(url.pathname==='/api/site/articles')return readerPage([article],url);
      if(['/api/site/categories','/api/site/sources'].includes(url.pathname))return {items:[]};
      if(url.pathname==='/api/site/topics')return {groups:[],topics:[]};
      if(url.pathname==='/api/site/engagement'){
        if(!req.headers.cookie?.includes('reader_visitor=')){
          const token=++minted;if(token===1)await new Promise<void>(resolve=>{releaseFirst=resolve;});
          res.setHeader('Set-Cookie',`reader_visitor=visitor-${token}; Path=/; HttpOnly; SameSite=Lax`);
        }
        return {items:[{id:article.id,views:0,likes:0,liked:false}]};
      }
    }));
    const context=await browser.newContext(),a=await context.newPage(),b=await context.newPage();
    await visit(a,web.origin+'/');await expect.poll(()=>!!releaseFirst).toBe(true);await visit(b,web.origin+'/');await b.waitForLoadState('networkidle');
    releaseFirst!();await expect(a.getByRole('button',{name:'点赞',exact:true})).toBeEnabled();await expect(b.getByRole('button',{name:'点赞',exact:true})).toBeEnabled();
    assert.equal(minted,1);
  }finally{releaseFirst?.();await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`mobile categories and additional topics preserve independent selections (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const topics=Array.from({length:8},(_,i)=>({slug:'topic-'+i,name:'技术主题 '+i,group:'field',definition:'Topic',brand:null,total:1,recent:1,indexable:true,latest:null}));
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage([feedItem({id:'mobile-nav',title:'Navigation result'})],url);
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI 编程'}]};
      if(url.pathname==='/api/site/topics')return {groups:[],topics};
      if(url.pathname==='/api/site/sources')return {items:[]};
    }));
    const page=await browser.newPage({viewport:{width:390,height:844}});await visit(page,web.origin+'/');
    await page.getByText('类别：全部类别',{exact:false}).click();await page.getByRole('navigation',{name:'文章类别'}).getByRole('link',{name:'AI 编程',exact:true}).click();await expect(page).toHaveURL(/category=coding/);
    await page.getByText('主题：全部主题',{exact:true}).click();await page.getByRole('navigation',{name:'全部技术主题'}).getByRole('link',{name:'技术主题 7',exact:true}).click();
    await expect(page).toHaveURL(/topic=topic-7/);let query=new URL(page.url()).searchParams;assert.equal(query.get('category'),'coding');assert.equal(query.get('topic'),'topic-7');
    await expect(page.getByText('主题：技术主题 7',{exact:true})).toBeVisible();
    await page.getByLabel('移除类别：AI 编程',{exact:true}).click();await expect(page).not.toHaveURL(/category=/);query=new URL(page.url()).searchParams;assert.equal(query.has('category'),false);assert.equal(query.get('topic'),'topic-7');
    await page.goBack();await expect(page.getByLabel('移除类别：AI 编程',{exact:true})).toBeVisible();
    for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`topic overlay dismisses, restores focus and closes after navigation (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const topics=Array.from({length:12},(_,i)=>({slug:'topic-'+i,name:'技术主题 '+i,group:'field',definition:'Topic',brand:null,total:1,recent:1,indexable:true,latest:null}));
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage([feedItem({id:'overlay',title:'Overlay result'})],url);
      if(url.pathname==='/api/site/topics')return {groups:[],topics};
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI 编程'}]};
      if(url.pathname==='/api/site/sources')return {items:[]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900}});await visit(page,web.origin+'/?category=coding');
    const trigger=page.locator('summary').filter({hasText:/更多主题|技术主题 11/}),panel=page.getByRole('navigation',{name:'全部技术主题'});
    for(const width of [961,1024,1920]){await page.setViewportSize({width,height:900});await trigger.click();await expect(panel).toBeVisible();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.keyboard.press('Escape');}
    await trigger.click();await expect(panel).toBeVisible();
    await expect(panel.getByRole('link',{name:'全部主题',exact:true})).toBeHidden();
    await page.getByRole('searchbox').click();await expect(panel).toBeHidden();
    await trigger.click();await trigger.click();await expect(panel).toBeHidden();
    await trigger.focus();await page.keyboard.press('Enter');await page.keyboard.press('Tab');
    await expect(panel.locator('a:visible').first()).toBeFocused();
    await page.keyboard.press('Escape');await expect(panel).toBeHidden();await expect(trigger).toBeFocused();
    await trigger.click();await panel.getByRole('link',{name:'技术主题 11',exact:true}).click();
    await expect(page).toHaveURL(/topic=topic-11/);assert.equal(new URL(page.url()).searchParams.get('category'),'coding');await expect(panel).toBeHidden();
    await trigger.click();await panel.getByRole('link',{name:'技术主题 11',exact:true}).click();await expect(panel).toBeHidden();
    await page.getByRole('navigation',{name:'文章主题'}).getByRole('link',{name:'全部主题',exact:true}).click();
    await expect(page).not.toHaveURL(/topic=/);assert.equal(new URL(page.url()).searchParams.get('category'),'coding');
    await page.goBack();await expect(page).toHaveURL(/topic=topic-11/);await expect(panel).toBeHidden();
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`article outline follows nested sections, closes on mobile and preserves back navigation (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const outline=[{id:'sec-1',text:'First chapter',level:2},{id:'sec-2',text:'First detail',level:3},{id:'sec-3',text:'Nested detail',level:4},{id:'sec-4',text:'Second detail',level:3},{id:'sec-5',text:'Second chapter',level:2},{id:'sec-6',text:'Last chapter',level:2}];
  const article=itemDetail({id:'outline-reading',title:'A long reading',outline,bodyHtml:outline.map(entry=>`<h${entry.level} id="${entry.id}">${entry.text}</h${entry.level}>`+`<p>${'Reading this section. '.repeat(90)}</p>`.repeat(3)).join('')});
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage([article],url);
      if(url.pathname==='/api/site/items/'+article.id)return article;
      if(url.pathname==='/api/site/engagement')return {items:[{id:article.id,views:0,likes:0,liked:false}]};
      if(url.pathname==='/api/site/items/'+article.id+'/view')return {id:article.id,views:1,likes:0,liked:false};
      if(['/api/site/categories','/api/site/sources'].includes(url.pathname))return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});await visit(page,web.origin+'/?q=reading');await page.getByRole('link',{name:article.title,exact:true}).click();
    const toc=page.getByRole('navigation',{name:'本文目录',exact:true});
    await expect(toc.getByRole('link',{name:'Nested detail',exact:true})).toBeVisible();
    await toc.getByRole('button',{name:'收起：First detail',exact:true}).click();await expect(toc.getByRole('link',{name:'Nested detail',exact:true})).toBeHidden();
    await toc.getByRole('button',{name:'展开：First detail',exact:true}).click();
    await toc.getByRole('link',{name:'Nested detail',exact:true}).click();await expect(toc.getByRole('link',{name:'Nested detail',exact:true})).toHaveAttribute('aria-current','location');await expect(page.getByRole('heading',{name:'Nested detail',exact:true})).toBeFocused();
    await toc.getByRole('button',{name:'收起：First chapter',exact:true}).click();await expect(toc.getByRole('link',{name:'Nested detail',exact:true})).toBeHidden();
    await expect(toc.getByRole('link',{name:/First chapter.*当前章节/})).toHaveAttribute('aria-current','location');
    await page.mouse.wheel(0,80);await expect(toc.getByRole('button',{name:'展开：First chapter',exact:true})).toHaveAttribute('aria-expanded','false');
    await toc.getByRole('button',{name:'展开：First chapter',exact:true}).click();
    await page.getByRole('heading',{name:'Second chapter',exact:true}).evaluate(el=>el.scrollIntoView());await expect(toc.getByRole('link',{name:'Second chapter',exact:true})).toHaveAttribute('aria-current','location');
    await page.setViewportSize({width:390,height:844});await page.locator('summary[aria-label="展开文章目录"]').click();const mobile=page.getByRole('navigation',{name:'折叠文章目录',exact:true});
    await mobile.getByRole('link',{name:'First chapter',exact:true}).click();await expect(mobile).toBeHidden();await expect(page.getByRole('heading',{name:'First chapter',exact:true})).toBeFocused();await expect(page.locator('summary[aria-label="展开文章目录"]')).toContainText('First chapter');
    await page.locator('summary[aria-label="展开文章目录"]').click();await page.keyboard.press('Escape');await expect(mobile).toBeHidden();await expect(page.locator('summary[aria-label="展开文章目录"]')).toBeFocused();
    await page.goBack();await expect(page).toHaveURL(web.origin+'/?q=reading');
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`article progress and focus controls preserve the current section (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const outline=['Start','Middle','End'].map((text,i)=>({id:'sec-'+(i+1),text,level:2}));
  const body=(language:string,count:number)=>outline.map(entry=>`<h2 id="${entry.id}">${language} ${entry.text}</h2>`+`<p>${('Readable '+language+' content. ').repeat(60)}</p>`.repeat(count)).join('');
  const article=itemDetail({id:'progress-reading',title:'Reading progress',outline,bodyHtml:body('Original',9),translation:{bodyHtml:body('中文',4),outline:outline.map(entry=>({...entry,text:'中文 '+entry.text})),complete:true}});
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/items/'+article.id)return article;
      if(url.pathname==='/api/site/engagement')return {items:[{id:article.id,views:0,likes:0,liked:false}]};
      if(url.pathname==='/api/site/items/'+article.id+'/view')return {id:article.id,views:1,likes:0,liked:false};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});await visit(page,web.origin+'/items/'+article.id);
    const progress=page.getByRole('progressbar',{name:'正文阅读进度',exact:true}),region=page.getByRole('region',{name:'文章正文',exact:true});await expect(progress).toHaveAttribute('aria-valuenow','0');
    await page.evaluate(()=>{const from=document.getElementById('sec-2')!,to=document.getElementById('sec-3')!;scrollTo(0,scrollY+from.getBoundingClientRect().top+(to.getBoundingClientRect().top-from.getBoundingClientRect().top)*.35-parseFloat(getComputedStyle(from).scrollMarginTop));});
    const sectionRatio=()=>page.evaluate(()=>{const from=document.getElementById('sec-2')!,to=document.getElementById('sec-3')!;return (parseFloat(getComputedStyle(from).scrollMarginTop)-from.getBoundingClientRect().top)/(to.getBoundingClientRect().top-from.getBoundingClientRect().top);});
    await expect(page.getByRole('navigation',{name:'本文目录',exact:true}).getByRole('link',{name:'中文 Middle',exact:true})).toHaveAttribute('aria-current','location');
    await expect(region).toContainText('中文 Middle');
    await page.getByRole('button',{name:'开启专注模式',exact:true}).click();await expect(page.getByRole('navigation',{name:'本文目录',exact:true})).toBeHidden();await expect(page.getByRole('navigation',{name:'主导航',exact:true})).toBeHidden();await expect.poll(sectionRatio).toBeCloseTo(.35,1);
    await page.getByLabel('阅读设置',{exact:true}).click();await page.getByRole('slider',{name:'正文字号',exact:true}).press('End');await expect.poll(sectionRatio).toBeCloseTo(.35,1);await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'退出专注模式',exact:true}).click();await expect(page.getByRole('navigation',{name:'本文目录',exact:true})).toBeVisible();await expect.poll(sectionRatio).toBeCloseTo(.35,1);
    await page.emulateMedia({reducedMotion:'no-preference'});await page.getByRole('button',{name:'开启专注模式',exact:true}).focus();
    for(let i=0;i<4;i++)await page.keyboard.press('Enter');
    await expect(page.getByRole('button',{name:'开启专注模式',exact:true})).toHaveAttribute('aria-pressed','false');await expect.poll(sectionRatio).toBeCloseTo(.35,1);await page.emulateMedia({reducedMotion:'reduce'});
    const beforePageDown=await page.evaluate(()=>scrollY);await page.keyboard.press('PageDown');await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(beforePageDown+100);
    // Additional content after the article must not make a finished body look unfinished.
    await region.evaluate(el=>{const extra=document.createElement('div');extra.style.height='2400px';extra.textContent='Article tools below the body';el.closest('article')!.after(extra);});
    await region.evaluate(el=>scrollTo(0,scrollY+el.getBoundingClientRect().bottom-innerHeight));await expect(progress).toHaveAttribute('aria-valuenow','100');
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`focus mode without an outline retains reading position and resets after leaving (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const paragraphs=(word:string,n:number)=>Array.from({length:n},()=>'<p>'+(`${word} content. `.repeat(80))+'</p>').join('');
  const article=itemDetail({id:'unmatched-reading',title:'Different chapter structures',bodyHtml:'<h2 id="sec-1">Original only heading</h2>'+paragraphs('Original',40),outline:[{id:'sec-1',text:'Original only heading',level:2}],translation:{bodyHtml:paragraphs('中文',16),outline:[],complete:false}});
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/items/'+article.id)return article;
      if(url.pathname==='/api/site/articles')return readerPage([article],url);
      if(['/api/site/categories','/api/site/sources'].includes(url.pathname))return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
      if(url.pathname==='/api/site/engagement')return {items:[{id:article.id,views:0,likes:0,liked:false}]};
      if(url.pathname==='/api/site/items/'+article.id+'/view')return {id:article.id,views:1,likes:0,liked:false};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});await visit(page,web.origin+'/items/'+article.id);const body=page.getByRole('region',{name:'文章正文',exact:true});
    await expect(page.getByRole('progressbar',{name:'正文阅读进度'})).toHaveAttribute('aria-valuenow','0');
    await body.evaluate(el=>scrollTo(0,scrollY+el.getBoundingClientRect().top+el.getBoundingClientRect().height*.4-parseFloat(getComputedStyle(el).scrollMarginTop)));
    for(const label of ['开启专注模式','退出专注模式']){
      await page.getByRole('button',{name:label,exact:true}).click();
      await expect.poll(()=>body.evaluate(el=>(parseFloat(getComputedStyle(el).scrollMarginTop)-el.getBoundingClientRect().top)/el.getBoundingClientRect().height)).toBeCloseTo(.4,1);
    }
    await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'开启专注模式',exact:true}).click();await expect(page.getByRole('navigation',{name:'底部导航',exact:true})).toBeHidden();
    await page.getByRole('button',{name:'回到顶部',exact:true}).click();await expect.poll(()=>page.evaluate(()=>scrollY)).toBe(0);
    await visit(page,web.origin+'/');await expect(page.getByRole('navigation',{name:'底部导航',exact:true})).toBeVisible();await page.getByRole('link',{name:article.title,exact:true}).click();await expect(page.getByRole('button',{name:'开启专注模式',exact:true})).toHaveAttribute('aria-pressed','false');
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`short articles finish their visible body and summaries have no reading progress (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const short=itemDetail({id:'short-reading',title:'Short article',summary:null,bodyHtml:'<p>A complete short article.</p>'});
  const summary=itemDetail({id:'summary-only',title:'Summary only',bodyHtml:null,bodyState:{status:'not-permitted',bodyRevision:1,refreshPending:false,issues:[]}});
  try{
    web=await startWebServer(fakeApi(url=>{if(url.pathname==='/api/site/items/'+short.id)return short;if(url.pathname==='/api/site/items/'+summary.id)return summary;if(url.pathname==='/api/site/engagement')return {items:[]};}));
    const page=await browser.newPage({viewport:{width:390,height:844}});await visit(page,web.origin+'/items/'+short.id);
    await expect(page.getByRole('progressbar',{name:'正文阅读进度'})).toHaveAttribute('aria-valuenow','100');
    await visit(page,web.origin+'/items/'+summary.id);await expect(page.getByRole('progressbar',{name:'正文阅读进度'})).toHaveCount(0);
    await expect(page.getByRole('link',{name:'前往原文阅读',exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:'打开原文',exact:true})).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`stored translation displays title, summary, body and outline with one original link (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,writes=0;
  const article=itemDetail({id:'translation-ui',title:'A translated article',summary:'An original summary.',metadataTranslation:{title:'翻译后的文章标题',summary:'已经翻译的文章摘要。'},body:{html:'<h2 id="sec-1">中文标题</h2><p>已经保存的中文译文。</p>',outline:[{id:'sec-1',text:'中文标题',level:2}],language:'translation',contentLanguage:'zh',complete:false,readingMinutes:1}});
  try{
    web=await startWebServer(fakeApi((url,res,req)=>{if(url.pathname==='/api/site/articles')return readerPage([article,feedItem({id:'not-translated',title:'Untranslated title'})],url);if(['/api/site/categories','/api/site/sources'].includes(url.pathname))return {items:[]};if(url.pathname==='/api/site/topics')return {topics:[]};if(url.pathname==='/api/site/items/translation-ui')return article;if(url.pathname==='/api/admin/me'){res.statusCode=401;return {};}if(req.method!=='GET'&&url.pathname!=='/api/site/track')writes++;}));
    const page=await browser.newPage({viewport:{width:390,height:800}});await visit(page,web.origin+'/');
    await expect(page.getByRole('link',{name:'翻译后的文章标题',exact:true})).toBeVisible();await expect(page.getByRole('link',{name:'Untranslated title',exact:true})).toBeVisible();
    await page.getByRole('link',{name:'翻译后的文章标题',exact:true}).click();
    await expect(page.getByRole('heading',{level:1})).toHaveText('翻译后的文章标题');await expect(page.getByText('已经翻译的文章摘要。',{exact:true})).toBeVisible();
    await expect(page.locator('article .prose')).toContainText('已经保存的中文译文');await expect(page.getByRole('status').filter({hasText:'译文尚不完整'})).toBeVisible();
    await expect(page.getByRole('group',{name:'文章语言'})).toHaveCount(0);
    const original=page.getByRole('link',{name:'打开原文',exact:true});await expect(original).toHaveCount(1);await expect(original).toHaveAttribute('href',article.links.original);await expect(original).toHaveAttribute('target','_blank');
    await page.setViewportSize({width:1440,height:900});await expect(page.getByRole('navigation',{name:'本文目录'}).getByRole('link',{name:'中文标题'})).toBeVisible();
    assert.equal(writes,0);
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`translated title and summary remain readable without a full text body (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const article=itemDetail({id:'metadata-only',title:'Original title',summary:'Original summary.',bodyHtml:null,metadataTranslation:{title:'只有摘要的文章',summary:'中文摘要。'},bodyState:{status:'not-permitted',bodyRevision:null,refreshPending:false,issues:[]}});
  try{
    web=await startWebServer(fakeApi(url=>{if(url.pathname==='/api/site/items/'+article.id)return article;}));
    const page=await browser.newPage({viewport:{width:390,height:800}});await visit(page,web.origin+'/items/'+article.id);
    await expect(page.getByRole('heading',{level:1})).toHaveText('只有摘要的文章');await expect(page.getByText('中文摘要。',{exact:true})).toBeVisible();
    await expect(page.getByRole('group',{name:'文章语言'})).toHaveCount(0);await expect(page.getByRole('link',{name:'前往原文阅读',exact:true})).toHaveAttribute('href',article.links.original);
    await expect(page.locator(`a[href="${article.links.original}"]`)).toHaveCount(1);
    await expect(page.getByRole('region',{name:'文章正文',exact:true})).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`reading display preferences apply, persist, synchronize and reset without changing article data (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;let writes=0;
  const article=itemDetail({id:'display-ui',title:'Reading display',bodyHtml:'<h2 id="sec-1">A saved section</h2><pre><code>const readable = true;</code></pre>'+Array.from({length:8},()=>'<p>'+('这是一段可调整字体的正文。Readable article content. '.repeat(30))+'</p>').join(''),outline:[{id:'sec-1',text:'A saved section',level:2}]});
  try{
    web=await startWebServer(fakeApi((url,res,req)=>{
      if(url.pathname==='/api/site/items/display-ui')return article;
      // Normal view accounting must succeed without adding an error notice above the display controls.
      if(url.pathname==='/api/site/engagement')return {items:[{id:article.id,views:0,likes:0,liked:false}]};
      if(url.pathname==='/api/site/items/display-ui/view')return {id:article.id,views:1,likes:0,liked:false};
      if(url.pathname==='/api/admin/me'){res.statusCode=401;return {};}
      if(req.method!=='GET'&&url.pathname!=='/api/site/track')writes++;
    }));
    const context=await browser.newContext({viewport:{width:1920,height:900}}),page=await context.newPage();await visit(page,web.origin+'/items/display-ui');const body=page.locator('article .prose');
    const settings=page.getByLabel('阅读设置',{exact:true}),slider=page.getByRole('slider',{name:'正文字号',exact:true});
    const reset=page.getByRole('button',{name:'重置设置',exact:true});
    const resetHint=page.getByText('重置设置',{exact:true});
    const family=(tab:Page)=>tab.locator('article .prose').evaluate(el=>getComputedStyle(el).fontFamily);
    const defaultFamily=await family(page);
    const font=()=>body.evaluate(el=>parseFloat(getComputedStyle(el).fontSize)),height=()=>body.evaluate(el=>parseFloat(getComputedStyle(el).lineHeight)),width=()=>body.evaluate(el=>el.getBoundingClientRect().width);
    const codeFont=()=>body.locator('pre code').evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
    await settings.click();await expect(page.getByText('阅读设置',{exact:true})).toBeVisible();await expect(reset).toBeDisabled();
    await expect(resetHint).toBeHidden();
    await settings.focus();await page.keyboard.press('Tab');await expect(slider).toBeFocused();
    await expect(page.getByRole('button',{name:'恢复图表提示',exact:true})).toHaveCount(0);await expect.poll(codeFont).toBe(13);
    await expect(slider).toHaveValue('18');await expect(page.getByText('18px',{exact:true})).toBeVisible();
    const track=await slider.boundingBox();assert(track);
    const midpoint={x:track.x+track.width/2,y:track.y+track.height/2};
    await page.mouse.click(midpoint.x,midpoint.y);await expect(slider).toHaveValue('20');
    await expect(page.getByText('显示设置已记住',{exact:true})).toHaveCount(0);
    await reset.hover();await expect(resetHint).toBeVisible();
    await resetHint.hover();await expect(resetHint).toBeVisible();
    await slider.hover();await expect(resetHint).toBeHidden();
    await settings.focus();await page.keyboard.press('Tab');await expect(reset).toBeFocused();await expect(resetHint).toBeVisible();
    await page.keyboard.press('Tab');await expect(slider).toBeFocused();await expect(resetHint).toBeHidden();
    await slider.press('Home');await expect(slider).toHaveValue('14');await expect.poll(font).toBe(14);
    await slider.press('End');await expect(slider).toHaveValue('26');await expect.poll(font).toBe(26);
    await slider.press('ArrowLeft');await expect(page.getByText('25px',{exact:true})).toBeVisible();await expect.poll(font).toBe(25);
    await page.mouse.click(midpoint.x,midpoint.y);await expect(slider).toHaveValue('20');
    await page.getByRole('group',{name:'正文行距',exact:true}).getByRole('radio',{name:'宽松',exact:true}).check();
    await page.getByRole('group',{name:'正文宽度',exact:true}).getByRole('radio',{name:'窄',exact:true}).check();
    const fonts=page.getByRole('group',{name:'正文字体',exact:true});
    await fonts.getByRole('radio',{name:'宋体',exact:true}).check();await expect.poll(()=>family(page)).toContain('Songti SC');
    await expect.poll(font).toBe(20);await expect.poll(height).toBe(40);assert(await width()<=641);const narrow=await width();
    await expect.poll(codeFont).toBe(14.5);
    const second=await context.newPage();await visit(second,web.origin+'/items/display-ui');
    await expect.poll(()=>family(second)).toContain('Songti SC');
    assert.equal(await second.locator('article .prose').evaluate(el=>parseFloat(getComputedStyle(el).fontSize)),20);
    await second.getByLabel('阅读设置',{exact:true}).click();await second.getByRole('slider',{name:'正文字号',exact:true}).fill('22');
    await second.getByRole('radio',{name:'宋体',exact:true}).press('ArrowRight');
    await second.getByRole('radio',{name:'黑体',exact:true}).press('ArrowRight');
    await expect(second.getByRole('radio',{name:'楷体',exact:true})).toBeChecked();
    await second.getByRole('group',{name:'正文宽度',exact:true}).getByRole('radio',{name:'宽',exact:true}).check();
    await expect.poll(()=>family(page)).toContain('KaiTi');await expect.poll(font).toBe(22);await expect.poll(width).toBeGreaterThan(narrow+100);
    await expect.poll(codeFont).toBe(16);assert.equal(await body.locator('.code-block-lines').evaluate(el=>parseFloat(getComputedStyle(el).fontSize)),16);
    await visit(page,page.url());await expect.poll(font).toBe(22);await expect.poll(height).toBe(44);await settings.click();
    await expect(fonts.getByRole('radio',{name:'楷体',exact:true})).toBeChecked();await expect(page.getByRole('group',{name:'正文宽度',exact:true}).getByRole('radio',{name:'宽',exact:true})).toBeChecked();
    for(const size of [320,390,1440]){await page.setViewportSize({width:size,height:800});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
    await reset.press('Enter');await expect(slider).toBeFocused();await expect(reset).toBeDisabled();await expect(slider).toHaveValue('18');await expect(fonts.getByRole('radio',{name:'黑体',exact:true})).toBeChecked();
    await expect.poll(()=>second.locator('article .prose').evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBe(18);
    await expect.poll(()=>family(second)).toBe(defaultFamily);await expect.poll(codeFont).toBe(13);
    await page.evaluate(()=>localStorage.setItem('agi-dawn-reading-display-v1','{"size":"larger","spacing":"loose","width":"wide"}'));await visit(page,page.url());
    await expect.poll(font).toBe(22);await expect.poll(height).toBe(44);await expect.poll(()=>family(page)).toBe(defaultFamily);
    await page.evaluate(()=>localStorage.setItem('agi-dawn-reading-display-v1','{"size":27,"font":"unknown","spacing":"loose","width":"wide"}'));await visit(page,page.url());
    await expect.poll(font).toBe(18);await expect.poll(height).toBe(36);await expect.poll(()=>family(page)).toBe(defaultFamily);
    await page.evaluate(()=>localStorage.setItem('agi-dawn-reading-display-v1','{'));await visit(page,page.url());await expect.poll(height).toBeCloseTo(32.4,1);assert.equal(writes,0);
    const denied=await browser.newContext({viewport:{width:390,height:800}});await denied.addInitScript(()=>{Object.defineProperty(window,'localStorage',{get(){throw new DOMException('blocked','SecurityError');}});});const blocked=await denied.newPage();await visit(blocked,web.origin+'/items/display-ui');await blocked.getByLabel('阅读设置',{exact:true}).click();await blocked.getByRole('slider',{name:'正文字号',exact:true}).fill('20');await expect.poll(()=>blocked.locator('article .prose').evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBe(20);await expect(blocked.getByRole('status').filter({hasText:'当前标签页'})).toBeVisible();await visit(blocked,blocked.url());assert.equal(await blocked.locator('article .prose').evaluate(el=>parseFloat(getComputedStyle(el).fontSize)),17);await denied.close();
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`floating theme toggle follows the displayed theme, persists and synchronizes (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const article=itemDetail({id:'theme-ui',title:'Theme switching',bodyHtml:'<p>'+('Readable article content. '.repeat(1200))+'</p>'});
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/items/'+article.id)return article;
      if(url.pathname==='/api/site/articles')return readerPage([article],url);
      if(['/api/site/categories','/api/site/sources'].includes(url.pathname))return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
      if(url.pathname==='/api/site/engagement')return {items:[{id:article.id,views:0,likes:0,liked:false}]};
      if(url.pathname==='/api/site/items/'+article.id+'/view')return {id:article.id,views:1,likes:0,liked:false};
    }));
    const context=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light',reducedMotion:'reduce'}),page=await context.newPage();
    await visit(page,web.origin+'/items/'+article.id);
    const toggle=page.getByRole('button',{name:'主题切换',exact:true}),html=page.locator('html');
    await expect(toggle).toHaveCount(1);await expect(toggle).toBeVisible();await expect(toggle).toHaveAccessibleDescription(/当前为浅色/);
    await expect(page.locator('aside').first().getByRole('radiogroup',{name:'外观',exact:true})).toHaveCount(0);
    await page.evaluate(()=>scrollTo(0,1500));const position=await page.evaluate(()=>scrollY);
    await toggle.click();await expect(html).toHaveAttribute('data-theme','dark');await expect(toggle).toHaveAccessibleDescription(/当前为深色/);
    assert.equal(await page.evaluate(()=>scrollY),position);assert.equal(await page.evaluate(()=>localStorage.getItem('agidawn-theme')),'dark');
    await page.reload();await expect(html).toHaveAttribute('data-theme','dark');
    const other=await context.newPage();await visit(other,web.origin+'/');await expect(other.getByRole('button',{name:'主题切换',exact:true})).toHaveCount(1);await expect(other.locator('html')).toHaveAttribute('data-theme','dark');
    await toggle.focus();await toggle.press('Enter');await expect(html).toHaveAttribute('data-theme','light');await expect(other.locator('html')).toHaveAttribute('data-theme','light');
    assert.equal(await page.evaluate(()=>localStorage.getItem('agidawn-theme')),null);
    await page.emulateMedia({colorScheme:'dark'});await expect(html).toHaveAttribute('data-theme','dark');
    await toggle.press('Space');await expect(html).toHaveAttribute('data-theme','light');assert.equal(await page.evaluate(()=>localStorage.getItem('agidawn-theme')),'light');
    await page.emulateMedia({colorScheme:'light'});await expect(html).toHaveAttribute('data-theme','light');
    // An explicit choice stays explicit when the operating system changes to match it.
    assert.equal(await page.evaluate(()=>localStorage.getItem('agidawn-theme')),'light');
    await page.setViewportSize({width:390,height:667});await page.evaluate(()=>scrollTo(0,1500));await expect(page.getByRole('button',{name:'回到顶部',exact:true})).toBeVisible();
    await page.getByLabel('阅读设置',{exact:true}).click();await expect(page.getByText('阅读设置',{exact:true})).toBeInViewport({ratio:1});await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'开启专注模式',exact:true}).click();await expect(toggle).toBeVisible();await toggle.click();await expect(html).toHaveAttribute('data-theme','dark');
    await visit(other,web.origin+'/more');await expect(other.getByRole('radiogroup',{name:'外观',exact:true})).toHaveCount(0);
    await expect(other.getByRole('combobox',{name:'字体',exact:true})).toHaveCount(0);
    await other.getByRole('button',{name:'主题切换',exact:true}).click();await expect(html).toHaveAttribute('data-theme','light');
    assert.equal(await other.evaluate(()=>localStorage.getItem('agidawn-theme')),null);
    const denied=await browser.newContext({viewport:{width:390,height:844},colorScheme:'light',reducedMotion:'reduce'});
    await denied.addInitScript(()=>Object.defineProperty(window,'localStorage',{get(){throw new DOMException('blocked','SecurityError');}}));
    const blocked=await denied.newPage();await visit(blocked,web.origin+'/');
    for(const theme of ['dark','light','dark']){await blocked.getByRole('button',{name:'主题切换',exact:true}).click();await expect(blocked.locator('html')).toHaveAttribute('data-theme',theme);}
    await denied.close();
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`reader respects reduced motion for appearance and scrolling (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const article=itemDetail({id:'retained-motion',title:'Retained motion',bodyHtml:'<p>'+('Readable article content. '.repeat(1200))+'</p>'});
  try{
    web=await startWebServer(fakeApi(url=>{if(url.pathname==='/api/site/items/'+article.id)return article;if(url.pathname==='/api/site/engagement')return {items:[]};}));
    const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'light',reducedMotion:'reduce'});await visit(page,web.origin+'/items/'+article.id);
    for(const name of ['主题切换','开启专注模式']){
      const animated=await page.getByRole('button',{name,exact:true}).evaluate(async button=>{
        (button as HTMLButtonElement).click();let animated=false;
        for(let frame=0;frame<24;frame++){
          await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
          animated ||= document.getAnimations().some(animation=>animation.playState==='running'&&animation instanceof CSSAnimation&&animation.animationName.includes('view-transition'));
        }
        return animated;
      });
      assert(!animated,name+' applies without a page transition');
    }
    await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
    await expect(page.getByRole('button',{name:'退出专注模式',exact:true})).toHaveAttribute('aria-pressed','true');
    const back=page.getByRole('button',{name:'回到顶部',exact:true,includeHidden:true});
    const opacity=await back.evaluate(async button=>{
      window.scrollTo({top:4000,behavior:'instant'});const samples:number[]=[];
      for(let frame=0;frame<18;frame++){await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));samples.push(Number(getComputedStyle(button).opacity));}
      return samples;
    });
    assert.equal(opacity.at(-1),1,'the control reaches its visible state');
    const scrolling=page.evaluate(async()=>{
      const from=window.scrollY,samples:number[]=[];
      for(let frame=0;frame<60;frame++){await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));samples.push(window.scrollY);}
      return {from,samples};
    });
    await back.click();const movement=await scrolling;
    assert(!movement.samples.some(value=>value>0&&value<movement.from),'returning to the top skips intermediate scroll positions');
    await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBe(0);
    await page.evaluate(()=>window.scrollTo({top:4000,behavior:'instant'}));await expect(back).toBeEnabled();await expect(back).toBeVisible();
    await back.focus();await expect(back).toBeFocused();await back.press('Enter');await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBe(0);
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`figure notices show hover details and distinguish visit dismissal from permanent disable (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined,writes=0;
  const menuScript=Promise.withResolvers<void>();
  const issues=[{kind:'missing-figure' as const,message:'图表依赖原站样式，保存的图形可能不完整。'},{kind:'missing-figure' as const,message:'图表的外部引用未保存。'}];
  const styleIssues=[...Array.from({length:10},()=>({...issues[0]!})),{kind:'missing-figure' as const,message:'图表依赖原站样式，保留了文字说明，请对照原文。'}];
  const repeatedIssues=[...styleIssues,{...issues[1]!},{...issues[0]!},{...issues[1]!}];
  const detailsMessages=['图表的外部引用未保存。'];
  const articles=['figure-a','figure-b','figure-mixed','figure-style'].map(id=>itemDetail({id,title:id,bodyState:{status:'partial',bodyRevision:1,refreshPending:false,issues:id==='figure-style'?styleIssues:id==='figure-mixed'?[...repeatedIssues,{kind:'missing-formula',message:'部分公式保留为源文本，请对照原文。'}]:repeatedIssues}}));
  try{
    web=await startWebServer(fakeApi((url,res,req)=>{
      const article=articles.find(article=>url.pathname==='/api/site/items/'+article.id);if(article)return article;
      if(url.pathname==='/api/site/engagement')return {items:articles.map(({id})=>({id,views:0,likes:0,liked:false}))};
      const viewed=articles.find(article=>url.pathname==='/api/site/items/'+article.id+'/view');if(viewed)return {id:viewed.id,views:1,likes:0,liked:false};
      if(url.pathname==='/api/admin/me'){res.statusCode=401;return {};}
      if(req.method!=='GET'&&url.pathname!=='/api/site/track')writes++;
    }));
    const context=await browser.newContext({viewport:{width:1440,height:900}}),page=await context.newPage();
    await page.route('**/FigureDismissMenu-*.js',async route=>{await menuScript.promise;await route.continue();});
    await page.addInitScript(()=>localStorage.setItem('agi-dawn-figure-notices-v1:figure-a','hidden'));
    const notice=page.getByRole('button',{name:'部分图表可能显示不完整',exact:true}),trigger=page.getByRole('button',{name:'关闭图表提示',exact:true}),menu=page.getByRole('menu',{name:'关闭图表提示',exact:true}),details=page.getByRole('tooltip');
    await visit(page,web.origin+'/items/figure-style');const text=page.getByText('部分图表可能显示不完整',{exact:true});
    await expect(text).toBeVisible();await expect(notice).toHaveCount(0);await text.hover();await expect(details).toHaveCount(0);await text.click();await expect(details).toHaveCount(0);
    const original=page.getByRole('link',{name:'打开原文',exact:true});
    await expect(trigger).toBeDisabled();
    await original.focus();await page.keyboard.press('Tab');await expect(trigger).toBeFocused();
    menuScript.resolve();
    await expect(trigger).toBeEnabled();await expect(trigger).toBeFocused();
    await page.keyboard.press('Shift+Tab');await expect(original).toBeFocused();
    await page.keyboard.press('Tab');await expect(trigger).toBeFocused();
    await trigger.click();await menu.getByRole('menuitem',{name:'本次关闭直到下次访问',exact:true}).click();await expect(text).toHaveCount(0);await page.reload();await expect(text).toBeVisible();
    await visit(page,web.origin+'/items/figure-a');await expect(notice).toBeVisible();await expect(page.getByText('正文有缺失，请对照原文。',{exact:true})).toHaveCount(0);await expect(details).toHaveCount(0);
    await expect.poll(()=>page.evaluate(()=>localStorage.getItem('agi-dawn-figure-notices-v1:figure-a'))).toBe(null);
    await notice.hover();await expect(details.getByRole('listitem')).toHaveText(detailsMessages);await details.hover();await expect(details).toBeVisible();await page.keyboard.press('Escape');await expect(details).toHaveCount(0);
    await page.getByRole('heading',{name:'figure-a',exact:true}).click();await notice.focus();await expect(details).toContainText(detailsMessages[0]!);await page.keyboard.press('Escape');await expect(details).toHaveCount(0);
    await trigger.focus();await trigger.press('ArrowDown');await expect(menu.getByRole('menuitem',{name:'本次关闭直到下次访问',exact:true})).toBeFocused();await expect(menu.getByRole('menuitem')).toHaveCount(2);
    await page.keyboard.press('End');await expect(menu.getByRole('menuitem',{name:'永久禁用',exact:true})).toBeFocused();await page.keyboard.press('Escape');await expect(menu).toHaveCount(0);await expect(trigger).toBeFocused();
    await trigger.press('ArrowDown');await page.keyboard.press('ArrowUp');await expect(menu.getByRole('menuitem',{name:'永久禁用',exact:true})).toBeFocused();
    await page.keyboard.press('Home');await expect(menu.getByRole('menuitem',{name:'本次关闭直到下次访问',exact:true})).toBeFocused();
    await page.keyboard.press('Shift+Tab');await expect(menu).toHaveCount(0);await expect(notice).toBeFocused();
    await trigger.press('ArrowDown');await page.keyboard.press('Tab');await expect(menu).toHaveCount(0);await expect(trigger).not.toBeFocused();await expect(page.locator('body')).not.toBeFocused();
    await trigger.press('ArrowUp');await expect(menu.getByRole('menuitem',{name:'永久禁用',exact:true})).toBeFocused();
    // A non-modal menu must let a single outside click activate another control.
    const theme=page.getByRole('button',{name:'主题切换',exact:true}),previousTheme=await page.locator('html').getAttribute('data-theme');
    await theme.click();await expect(menu).toHaveCount(0);await expect(page.locator('html')).not.toHaveAttribute('data-theme',previousTheme!);
    await trigger.press('ArrowDown');await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
    await trigger.click();await menu.getByRole('menuitem',{name:'本次关闭直到下次访问',exact:true}).click();await expect(notice).toHaveCount(0);await expect(details).toHaveCount(0);
    await page.reload();await expect(notice).toBeVisible();await trigger.click();await menu.getByRole('menuitem',{name:'本次关闭直到下次访问',exact:true}).click();await visit(page,web.origin+'/items/figure-b');await visit(page,web.origin+'/items/figure-a');await expect(notice).toBeVisible();
    const other=await context.newPage();await visit(other,web.origin+'/items/figure-b');await expect(other.getByText('部分图表可能显示不完整',{exact:true})).toBeVisible();
    await page.setViewportSize({width:320,height:700});await notice.click();await expect(details).toContainText(issues[1]!.message);await trigger.click();await expect(menu.getByRole('menuitem',{name:'永久禁用',exact:true})).toBeVisible();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await menu.getByRole('menuitem',{name:'永久禁用',exact:true}).click();await expect(notice).toHaveCount(0);await expect(other.getByText('部分图表可能显示不完整',{exact:true})).toHaveCount(0);
    await page.reload();await expect(notice).toHaveCount(0);await visit(page,web.origin+'/items/figure-mixed');await expect(notice).toHaveCount(0);await expect(page.getByText('部分公式保留为源文本，请对照原文。',{exact:true})).toBeVisible();
    await page.getByLabel('阅读设置',{exact:true}).click();await page.getByRole('button',{name:'恢复图表提示',exact:true}).click();await expect(notice).toBeVisible();await expect(other.getByText('部分图表可能显示不完整',{exact:true})).toBeVisible();
    await page.keyboard.press('Escape');await visit(page,web.origin+'/items/figure-a');await expect(notice).toBeVisible();assert.equal(writes,0);
    const denied=await browser.newContext({viewport:{width:390,height:800}});await denied.addInitScript(()=>Object.defineProperty(window,'localStorage',{get(){throw new DOMException('blocked','SecurityError');}}));
    const blocked=await denied.newPage();await visit(blocked,web.origin+'/items/figure-a');await blocked.getByRole('button',{name:'关闭图表提示',exact:true}).click();await blocked.getByRole('menuitem',{name:'永久禁用',exact:true}).click();await expect(blocked.getByText('部分图表可能显示不完整',{exact:true})).toHaveCount(0);await expect(blocked.getByRole('status').filter({hasText:'浏览器未能记住'})).toBeVisible();
    await blocked.getByLabel('阅读设置',{exact:true}).click();await blocked.getByRole('button',{name:'恢复图表提示',exact:true}).click();await expect(blocked.getByText('部分图表可能显示不完整',{exact:true})).toBeVisible();await denied.close();
  }finally{menuScript.resolve();await browser.close();await web?.stop();}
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

for(const engine of [chromium,webkit])test(`exploration and article links lead to the article list with the selected topic (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const topics=[
    {slug:'mcp',name:'MCP 与工具调用',group:'field',definition:'工具接口与协议实践',brand:null,total:3,recent:1,indexable:true,latest:{title:'A practical MCP article',at:'2026-10-27T12:00:00Z'}},
    {slug:'empty',name:'空主题',group:'field',definition:'等待整理文章',brand:null,total:0,recent:0,indexable:false,latest:null},
  ];
  const article=itemDetail({id:'topic-navigation',title:'A practical MCP article',source:{id:'source-ui',name:'Source UI'},topics:[{slug:'mcp',name:'MCP 与工具调用'}]});
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/topics')return {groups:[{key:'field',name:'技术主题',blurb:'按技术内容查找'}],topics};
      if(url.pathname==='/api/site/articles')return readerPage(url.searchParams.get('topic')==='empty'?[]:[article],url);
      if(url.pathname==='/api/site/sources')return {items:[{id:'source-ui',name:'Source UI',url:null,description:null,articles:3,fulltext:false,latestAt:null}]};
      if(url.pathname==='/api/site/categories')return {items:[]};
      if(url.pathname==='/api/site/items/topic-navigation')return article;
    }));
    const page=await browser.newPage({viewport:{width:390,height:844}});await visit(page,web.origin+'/explore');
    const topic=page.getByRole('link',{name:'MCP 与工具调用',exact:true});
    await expect(topic).toContainText('3 篇文章');await expect(topic).toContainText('近 30 天 1 篇');await expect(topic).toContainText('A practical MCP article');
    await expect(topic.locator('time')).toHaveAttribute('datetime','2026-10-27T12:00:00Z');
    await expect(page.getByRole('listitem').filter({has:page.getByRole('heading',{name:'空主题'})})).toContainText('暂无文章');
    await topic.click();await expect(page.getByRole('heading',{level:1})).toHaveText('文章');
    await expect(page).toHaveURL(web.origin+'/?topic=mcp');
    await expect(page.getByText('主题：MCP 与工具调用',{exact:true})).toBeVisible();
    await expect(page.getByRole('navigation',{name:'底部导航'}).getByRole('link',{name:'文章',exact:true})).toHaveAttribute('aria-current','page');
    await page.getByRole('link',{name:'A practical MCP article',exact:true}).click();
    await page.getByRole('navigation',{name:'所属主题'}).getByRole('link',{name:'MCP 与工具调用',exact:true}).click();
    await expect(page).toHaveURL(web.origin+'/?topic=mcp');
    await page.getByRole('link',{name:'A practical MCP article',exact:true}).click();
    await page.locator('article header').getByRole('link',{name:'Source UI',exact:true}).click();
    await expect(page).toHaveURL(web.origin+'/?sourceId=source-ui');
    await expect(page.getByLabel('来源',{exact:true})).toHaveValue('source-ui');
    await page.getByRole('navigation',{name:'底部导航'}).getByRole('link',{name:'文章',exact:true}).click();await expect(page).toHaveURL(web.origin+'/?sourceId=source-ui');
    await page.getByRole('navigation',{name:'底部导航'}).getByRole('link',{name:'探索',exact:true}).click();await expect(page).toHaveURL(web.origin+'/explore');
    const bottom=page.getByRole('navigation',{name:'底部导航'});await expect(bottom.getByRole('link')).toHaveText(['文章','探索','我的']);
    await bottom.getByRole('link',{name:/^我的/}).click();
    await expect(page.locator('main a[href="/topics"],main a[href="/sources"]')).toHaveCount(0);
    await page.locator('main').getByRole('link',{name:'探索',exact:true}).click();
    await expect(bottom.getByRole('link',{name:'探索',exact:true})).toHaveAttribute('aria-current','page');
    await page.setViewportSize({width:1440,height:900});
    await expect(page.getByRole('link',{name:'空主题',exact:true})).toHaveCount(0);
    const plain=await browser.newPage({javaScriptEnabled:false,viewport:{width:390,height:844}});
    await plain.goto(web.origin+'/explore?view=sources');await plain.getByRole('navigation',{name:'探索方式'}).getByRole('link',{name:'主题',exact:true}).click();await expect(plain).toHaveURL(web.origin+'/explore');
    await plain.goto(web.origin+'/explore');await plain.getByRole('link',{name:'MCP 与工具调用',exact:true}).click();await expect(plain).toHaveURL(web.origin+'/?topic=mcp');
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`changing a topic keeps other filters and resets its previous page (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const topics=['mcp','skills'].map(slug=>({slug,name:slug==='mcp'?'MCP':'Skills',group:'field',definition:slug+' articles',brand:null,total:1,recent:1,indexable:true,latest:null}));
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/topics')return {groups:[],topics};
      if(url.pathname==='/api/site/sources')return {items:[{id:'source-ui',name:'Source UI',url:null,description:null,articles:2,fulltext:false}]};
      if(url.pathname==='/api/site/categories')return {items:[{id:'agents',name:'智能体工程'}]};
      if(url.pathname==='/api/site/articles')return readerPage(Array.from({length:26},(_,i)=>feedItem({id:'selected-topic-'+i,title:i===0||i===25?(url.searchParams.get('topic')??'All')+' result':'Other article '+i})),url);
    }));
    const page=await browser.newPage();
    await visit(page,web.origin+'/topics/mcp?q=tools&sourceId=source-ui&category=agents&from=2026-10-01&to=2026-10-28&page=2');
    await page.getByRole('navigation',{name:'文章主题'}).getByRole('link',{name:'Skills',exact:true}).click();
    await expect(page.getByRole('heading',{level:1})).toHaveText('文章');await expect(page.getByRole('link',{name:'skills result',exact:true})).toBeVisible();
    let url=new URL(page.url());assert.equal(url.pathname,'/');assert.equal(url.searchParams.get('topic'),'skills');assert.equal(url.searchParams.has('page'),false);
    for(const [name,value] of [['q','tools'],['sourceId','source-ui'],['category','agents'],['from','2026-10-01'],['to','2026-10-28']])assert.equal(url.searchParams.get(name),value);
    await page.reload();await expect(page.getByRole('navigation',{name:'文章主题'}).getByRole('link',{name:'Skills',exact:true})).toHaveAttribute('aria-current','page');
    await page.getByRole('navigation',{name:'文章主题'}).getByRole('link',{name:'全部主题',exact:true}).click();
    await expect(page.getByRole('heading',{level:1})).toHaveText('文章');await expect(page.getByRole('link',{name:'All result',exact:true})).toBeVisible();
    url=new URL(page.url());assert.equal(url.pathname,'/');assert.equal(url.searchParams.has('topic'),false);assert.equal(url.searchParams.get('sourceId'),'source-ui');
  }finally{await browser.close();await web?.stop();}
});

for(const engine of [chromium,webkit])test(`source cards show their latest article time and link only to their article list (${engine.name()})`,async()=>{
  const browser=await engine.launch();let web:WebServer|undefined;
  const sources=[
    {id:'source-ui',name:'Source UI',url:'https://example.org/feed.xml',description:null,articles:2,fulltext:false,latestAt:'2026-10-24T12:00:00.000Z'},
    {id:'undated',name:'Undated source',url:null,description:'Source without a timestamp',articles:0,fulltext:false,latestAt:null},
  ];
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/sources')return {items:sources};
      if(url.pathname==='/api/site/articles')return readerPage([feedItem({id:'source-article',title:'A source article'})],url);
      if(url.pathname==='/api/site/topics')return {groups:[],topics:[]};
      if(url.pathname==='/api/site/categories')return {items:[]};
    }));
    const page=await browser.newPage({viewport:{width:390,height:844}});await visit(page,web.origin+'/explore');
    await page.getByRole('navigation',{name:'探索方式'}).getByRole('link',{name:'来源',exact:true}).click();
    await expect(page).toHaveURL(web.origin+'/explore?view=sources');
    await expect(page.getByRole('navigation',{name:'探索方式'}).getByRole('link',{name:'来源',exact:true})).toHaveAttribute('aria-current','page');
    await page.reload();
    const source=page.getByRole('link',{name:'Source UI',exact:true});
    await expect(source.locator('time')).toHaveAttribute('datetime','2026-10-24T12:00:00.000Z');
    await expect(source).toContainText('2 篇已收录文章');await expect(source).toContainText('更新');
    await expect(page.locator('main a[target="_blank"]')).toHaveCount(0);
    await expect(page.getByRole('link',{name:'Undated source',exact:true}).locator('time')).toHaveCount(0);
    await source.click();await expect(page).toHaveURL(web.origin+'/?sourceId=source-ui');
    await expect(page.getByLabel('来源',{exact:true})).toHaveValue('source-ui');
    await expect(page.getByRole('heading',{level:1})).toHaveText('文章');await expect(page.getByRole('link',{name:'A source article',exact:true})).toBeVisible();
    await page.goBack();await expect(page).toHaveURL(web.origin+'/explore?view=sources');
    await page.getByRole('navigation',{name:'探索方式'}).getByRole('link',{name:'主题',exact:true}).click();await expect(page).toHaveURL(web.origin+'/explore');
  }finally{await browser.close();await web?.stop();}
});

test('desktop reading polish covers Go highlighting, no-body summary UX, search stepper, sidebar persistence and list search ergonomics',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  const picture='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="white"/></svg>').toString('base64');
  const full=itemDetail({
    id:'go-article',title:'Using Claude with Go',metadataTranslation:{title:'用 Claude 写 Go',summary:'Claude 协助 Go 调试。'},category:'coding',
    translation:{bodyHtml:`<p>第一处 Claude 与 <a href="https://example.org/ref">参考</a>。</p><pre><code class="language-go">package main\nfunc main() { println("Claude") }\n</code></pre><figure><img src="${picture}" alt="Go diagram" width="1600" height="900"><figcaption>图 1 架构图</figcaption></figure>`,outline:[],complete:true},
    matches:[{field:'title',language:'translation',snippet:'用 Claude 写 Go'},{field:'title',language:'original',snippet:'Using Claude with Go'},{field:'body',language:'translation',snippet:'第一处 Claude'}],
    related:[{...recommendation('rel-1','Related Go post'),readingMinutes:6}],
  });
  const summaryOnly=itemDetail({
    id:'summary-only',title:'Summary only item',summary:'仅有摘要。',intro:'仅有摘要。',bodyHtml:null,readingMinutes:null,
    bodyState:{status:'unavailable',bodyRevision:null,refreshPending:false,issues:[]},
  });
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage([full,summaryOnly],url);
      if(url.pathname==='/api/site/items/'+full.id)return full;
      if(url.pathname==='/api/site/items/'+summaryOnly.id)return summaryOnly;
      if(url.pathname==='/api/site/engagement')return {items:[{id:full.id,views:1,likes:0,liked:false},{id:summaryOnly.id,views:0,likes:0,liked:false}]};
      if(url.pathname.endsWith('/view'))return {id:full.id,views:2,likes:0,liked:false};
      if(url.pathname==='/api/site/categories')return {items:[{id:'coding',name:'AI Coding'}]};
      if(url.pathname==='/api/site/sources')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    await visit(page,web.origin+'/');
    // Summary-only badge in list & keyboard `/` shortcut + recent searches.
    await expect(page.getByText('仅摘要',{exact:true})).toBeVisible();
    await page.keyboard.press('/');
    await expect(page.getByRole('searchbox',{name:'搜索文章',exact:true})).toBeFocused();
    await page.keyboard.type('Claude');await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/q=Claude/);
    await expect(page).toHaveTitle(/搜索“Claude”/);
    // Redundant 标题原文命中 omitted when displayed Chinese title/summary already matches Claude.
    await expect(page.getByText('标题原文命中：',{exact:false})).toHaveCount(0);
    // Active filter chip carries dimension prefix.
    await expect(page.getByLabel('当前筛选',{exact:true})).toContainText('搜索：');
    // Sidebar collapse & custom width persist across reload.
    await page.getByRole('separator',{name:'调整侧栏宽度',exact:true}).focus();
    await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');
    const resizedWidth=await page.locator('#desktop-sidebar').evaluate(el=>Math.round(el.getBoundingClientRect().width));
    assert.ok(resizedWidth>194);
    await page.getByRole('button',{name:'收起侧栏',exact:true}).click();
    await page.reload();
    await expect(page.getByRole('button',{name:'展开侧栏',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'展开侧栏',exact:true}).click();
    await expect.poll(()=>page.locator('#desktop-sidebar').evaluate(el=>Math.round(el.getBoundingClientRect().width))).toBe(resizedWidth);
    // Navigate from search result into fulltext article: Go highlighting, external link target, search stepper & clear, caption in lightbox.
    await page.getByRole('link',{name:'用 Claude 写 Go',exact:true}).click();
    await expect(page.getByRole('link',{name:'返回列表',exact:true})).toBeVisible();
    await expect(page.locator('.article-category-badge')).toHaveText('AI Coding');
    await expect(page.locator('pre code.language-go')).toHaveClass(/hljs/);
    await expect(page.locator('[role="region"][aria-label="文章正文"] a[href="https://example.org/ref"]')).toHaveAttribute('target','_blank');
    const searchRegion=page.getByRole('region',{name:'搜索定位',exact:true});
    await expect(searchRegion).not.toContainText('搜索结果命中标题原文');
    await searchRegion.getByRole('button',{name:'下一处匹配',exact:true}).click();
    await expect(searchRegion).toContainText('1 /');
    const searchUrl=page.url();
    await searchRegion.getByRole('button',{name:'隐藏高亮',exact:true}).click();
    await expect(searchRegion.getByRole('button',{name:'下一处匹配'})).toHaveCount(0);
    await searchRegion.getByRole('button',{name:'显示高亮'}).click();
    await expect(searchRegion.getByRole('button',{name:'下一处匹配'})).toBeVisible();
    assert.equal(page.url(),searchUrl);
    await expect(page.getByRole('contentinfo',{name:'文章后续阅读'})).toContainText('约 6 分钟');
    await page.getByRole('button',{name:'查看大图：Go diagram',exact:true}).click();
    await expect(page.getByRole('dialog')).toContainText('图 1 架构图');
    await expect(page.getByRole('dialog').getByRole('button',{name:'放大图片',exact:true})).toBeEnabled();
    await page.keyboard.press('+');
    await expect(page.getByRole('dialog').getByRole('button',{name:'缩小图片',exact:true})).toBeEnabled();
    await page.keyboard.press('Escape');
    // Summary-only detail hides display settings, focus mode and duplicated footer actions, shows primary CTA.
    await visit(page,web.origin+'/items/summary-only');
    await expect(page.getByLabel('阅读设置',{exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'开启专注模式',exact:true})).toHaveCount(0);
    await expect(page.getByRole('link',{name:'前往原文阅读',exact:true})).toHaveAttribute('href',summaryOnly.links.original);
    await expect(page.getByRole('contentinfo',{name:'文章后续阅读'})).toHaveCount(0);
  }finally{await browser.close();await web?.stop();}
});

test('re-fix regressions: return-to-list across related reads, continuous wheel zoom, sticky search stepper, Escape search UX, multi-word snippets, cold bundle/no-JS KaTeX and collapsed sidebar pre-hydration',async()=>{
  const browser=await chromium.launch();let web:WebServer|undefined;
  const picture='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1200"><rect width="2400" height="1200" fill="white"/></svg>').toString('base64');
  const longKeyword='q'.repeat(128);
  const longOriginalSummary=`Leading English context before ${longKeyword} and trailing explanation after the long technical token.`;
  const clippedZhSummary='这里是一段明显超过列表卡片两行截断上限的中文摘要内容，前两行专门详细描述多智能体编排、上下文管理、提示词调试、评估基准、工具调用、可观测性追踪、记忆压缩、并发调度、权限边界控制与工程化落地实践细节，确保在宽屏桌面浏览器里前两行占满一百三十多个汉字且完全不包含第二个检索关键词，直到第三行结尾才真正出现 Rust 内存安全实践。';
  const goRustZhSummary='这是一段八十多字的中文摘要前半部分，介绍并发模型、调度器设计、队列治理、错误处理与线上性能观测等工程经验，末尾提到 Go 协程实践。';
  const goRustOrigSummary=`An English summary that starts with Go goroutine scheduling patterns. ${'Additional architecture details without the second keyword. '.repeat(5)}Finally it explains Rust ownership guarantees.`;
  const haSnippet=searchSnippet(`前文说明。${'哈'.repeat(3000)}结尾。`,['哈']);
  const feedItems=Array.from({length:25},(_,i)=>feedItem({
    id:i===15?'article-a':i===16?'article-clipped':i===17?'article-long-kw':i===18?'article-go-rust':i===19?'article-ha-run':`filler-${i}`,
    title:i===15?'Claude Guide':i===16?'Claude Engineering':i===17?'Long Keyword Article':i===18?'Systems Note':i===19?'Repeated Char Article':`Filler Article ${i}`,
    summary:i===15?'Deep dive into Rust memory safety.':i===16?'Engineering note about systems.':i===17?longOriginalSummary:i===18?goRustOrigSummary:i===19?'Summary without repeated char.':'Regular summary text for list scrolling.',
    metadataTranslation:i===15?{title:'用 Claude 构建系统',summary:'中文摘要未提及另一语言。'}
      :i===16?{title:'用 Claude 做工程',summary:clippedZhSummary}
      :i===17?{title:'超长关键词测试文章',summary:'中文摘要不包含该超长英文标识符。'}
      :i===18?{title:'系统工程笔记',summary:goRustZhSummary}
      :undefined,
    matches:i===15?[
      {field:'title',language:'translation',snippet:'用 Claude 构建系统'},
      {field:'title',language:'original',snippet:'Claude Guide'},
      {field:'summary',language:'original',snippet:'Deep dive into Rust memory safety.'},
    ]:i===16?[
      {field:'title',language:'translation',snippet:'用 Claude 做工程'},
      {field:'summary',language:'translation',snippet:'…直到第三行结尾才真正出现 Rust 内存安全实践。'},
    ]:i===17?[
      {field:'summary',language:'original',snippet:`…context before ${longKeyword} and trailing…`},
    ]:i===18?[
      {field:'summary',language:'translation',snippet:'…末尾提到 Go 协程实践。'},
      // Simulate an un-focused original summary snippet repeating Go; client must refocus on the missing word Rust.
      {field:'summary',language:'original',snippet:'An English summary that starts with Go goroutine scheduling patterns. Additional architecture details…'},
    ]:i===19?[
      {field:'body',language:'original',snippet:haSnippet},
    ]:undefined,
  }));
  const longBody=Array.from({length:40},(_,i)=>`<h2 id="sec-${i}">Section ${i}</h2><p>Paragraph ${i} mentions needle here. ${'Long filler prose for scrolling. '.repeat(25)}</p>`).join('')+`<p><img src="${picture}" alt="Wheel test diagram" width="2400" height="1200"></p>`;
  const articleA=itemDetail({
    id:'article-a',title:'Claude Guide',metadataTranslation:{title:'用 Claude 构建系统',summary:'中文摘要未提及另一语言。'},
    outline:Array.from({length:40},(_,i)=>({id:`sec-${i}`,text:`Section ${i}`,level:2})),
    translation:{bodyHtml:longBody,outline:Array.from({length:40},(_,i)=>({id:`sec-${i}`,text:`Section ${i}`,level:2})),complete:true},
    related:[recommendation('article-b','Article B')],
  });
  const articleB=itemDetail({id:'article-b',title:'Article B',bodyHtml:'<p>Article B content.</p>'});
  const mathArticle=itemDetail({id:'math-article',title:'Math Article',bodyHtml:'<p>Formula: <span data-reader-math="katex"><span class="katex"><span class="katex-html" aria-hidden="true"><span class="base"><span class="mord">x</span></span></span></span></span></p>'});
  try{
    web=await startWebServer(fakeApi(url=>{
      if(url.pathname==='/api/site/articles')return readerPage(feedItems,url);
      if(url.pathname==='/api/site/items/article-a')return articleA;
      if(url.pathname==='/api/site/items/article-b')return articleB;
      if(url.pathname==='/api/site/items/math-article')return mathArticle;
      if(url.pathname==='/api/site/engagement')return {items:[]};
      if(url.pathname==='/api/site/categories')return {items:[{id:'agents',name:'智能体工程'}]};
      if(url.pathname==='/api/site/sources')return {items:[]};
      if(url.pathname==='/api/site/topics')return {topics:[]};
    }));

    // 1. Cold start of normal article must not download Radix DropdownMenu or KaTeX CSS.
    const coldPage=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    const coldAssets:string[]=[];
    coldPage.on('response',res=>{if(res.url().includes('/assets/'))coldAssets.push(res.url());});
    await visit(coldPage,web.origin+'/items/article-b');
    assert.ok(!coldAssets.some(u=>/katex/i.test(u)),'normal article must not fetch KaTeX CSS');
    assert.ok(!coldAssets.some(u=>/Menu-|FigureDismissMenu-/i.test(u)),'normal article must not fetch lazy Menu chunk');
    for(const u of coldAssets.filter(u=>u.endsWith('.js'))){
      const text=await (await fetch(u)).text();
      assert.ok(!text.includes('radix-dropdown')&&!text.includes('DropdownMenuContent'),`${u} must not bundle Radix DropdownMenu`);
    }
    await coldPage.close();

    // 2. Math article with JavaScript disabled still loads KaTeX CSS in <head>.
    const noJsContext=await browser.newContext({javaScriptEnabled:false,viewport:{width:1440,height:900}});
    const noJsPage=await noJsContext.newPage();
    const katexRequests:number[]=[];
    noJsPage.on('response',res=>{if(/katex.*\.css/i.test(res.url()))katexRequests.push(res.status());});
    await noJsPage.goto(web.origin+'/items/math-article',{waitUntil:'load'});
    assert.ok(katexRequests.includes(200),'no-JS math article must load KaTeX stylesheet');
    await expect(noJsPage.locator('head link[rel="stylesheet"][href*="katex"]')).toHaveCount(1);
    const katexFont=await noJsPage.locator('.katex').evaluate(el=>getComputedStyle(el).fontFamily);
    assert.match(katexFont,/KaTeX/i,'KaTeX CSS rules apply without JavaScript');
    await noJsContext.close();

    // 3. Delayed scripts with saved collapsed sidebar: 60px rail hides expanded controls before hydration.
    const delayContext=await browser.newContext({viewport:{width:1440,height:900}});
    const delayPage=await delayContext.newPage();
    await delayPage.goto(web.origin+'/items/article-b',{waitUntil:'domcontentloaded'});
    await delayPage.evaluate(()=>localStorage.setItem('agidawn-sidebar-v1',JSON.stringify({collapsed:true,width:220})));
    let releaseScripts=()=>{};
    const holdScripts=new Promise<void>(resolve=>{releaseScripts=resolve;});
    await delayPage.route('**/*.js',async route=>{await holdScripts;await route.continue();});
    await delayPage.goto(web.origin+'/items/article-b',{waitUntil:'domcontentloaded'});
    const preHydration=await delayPage.evaluate(()=>{
      const aside=document.getElementById('desktop-sidebar')!;
      const expandedVisible=[...aside.querySelectorAll<HTMLElement>('.sidebar-expanded-only')].filter(el=>getComputedStyle(el).display!=='none').length;
      const overflow=aside.scrollWidth>aside.clientWidth+1;
      return {width:Math.round(aside.getBoundingClientRect().width),expandedVisible,overflow};
    });
    assert.equal(preHydration.width,60,'boot script sets 60px collapsed width before scripts load');
    assert.equal(preHydration.expandedVisible,0,'expanded-only controls stay hidden before hydration');
    assert.equal(preHydration.overflow,false,'60px rail has no horizontal overflow before hydration');
    releaseScripts();
    await expect(delayPage.getByRole('button',{name:'展开侧栏',exact:true})).toBeVisible();
    await delayContext.close();

    // 4. Multi-word snippet (including clamped line-3 hit & 128-char keyword), collapsed sidebar "我的" menu labels, list Escape UX, return-to-list after #main skip link, sticky search stepper in 900x480, continuous wheel zoom, keyboard Lightbox focus, 1280px outline label.
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    await visit(page,web.origin+'/?q='+encodeURIComponent('Claude Rust'));
    const card=page.locator('main ol > li').nth(15);
    await expect(card).toContainText('摘要原文命中：');
    await expect(card).toContainText('Rust');
    await expect(card).not.toContainText('标题原文命中：');
    const clippedCard=page.locator('main ol > li').nth(16);
    await expect(clippedCard).toContainText('摘要译文命中：');
    await expect(clippedCard).toContainText('Rust');
    await visit(page,web.origin+'/?q='+encodeURIComponent(longKeyword));
    const longKwCard=page.locator('main ol > li').nth(17);
    await expect(longKwCard).toContainText('摘要原文命中：');
    await expect(longKwCard).toContainText(longKeyword);

    // At 1920px searching "Go Rust", translated summary already shows Go -> original summary snippet must show missing Rust.
    await page.setViewportSize({width:1920,height:900});
    await visit(page,web.origin+'/?q='+encodeURIComponent('Go Rust'));
    const goRustCard=page.locator('main ol > li').nth(18);
    await expect(goRustCard).toContainText('摘要原文命中：');
    await expect(goRustCard).toContainText('Rust');
    await expect(goRustCard.locator('.reader-search-match')).not.toContainText('Go goroutine');

    // Consecutive 3000x single-char match ('哈') must remain compact instead of bloating card height.
    await visit(page,web.origin+'/?q='+encodeURIComponent('哈'));
    const haMatch=page.locator('main ol > li').nth(19).locator('.reader-search-match');
    await expect(haMatch).toBeVisible();
    const haBox=await haMatch.boundingBox();
    assert.ok(haBox&&haBox.height<160,`repeated-char snippet height must stay compact, got ${haBox?.height}`);

    await page.setViewportSize({width:1440,height:900});
    await visit(page,web.origin+'/?q='+encodeURIComponent('Claude Rust'));

    // Collapsing the sidebar keeps text labels visible inside the "我的" popover menu.
    await page.getByRole('button',{name:'收起侧栏',exact:true}).click();
    await expect(page.locator('#desktop-sidebar')).toHaveCSS('width','60px');
    await page.locator('.sidebar-options-trigger').click();
    const optionsPopover=page.locator('#sidebar-options');
    await expect(optionsPopover).toBeVisible();
    for(const label of ['关于','更新日志','反馈']){
      const labelEl=optionsPopover.locator('.sidebar-nav-label',{hasText:label});
      await expect(labelEl).toBeVisible();
      const box=await labelEl.boundingBox();
      assert.ok(box&&box.width>10&&box.height>10,`collapsed "我的" menu item "${label}" must render visible text`);
    }
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'展开侧栏',exact:true}).click();

    // Escape in list searchbox preserves keyword; Escape inside recent searches closes menu without reopening.
    const searchbox=page.getByRole('searchbox',{name:'搜索文章',exact:true});
    await searchbox.focus();
    await page.keyboard.press('Enter');
    await searchbox.focus();
    await page.keyboard.press('Escape');
    await expect(searchbox).toHaveValue('Claude Rust');
    await expect(searchbox).not.toBeFocused();
    await page.getByRole('button',{name:'清除搜索',exact:true}).click();
    await expect(page.getByLabel('最近搜索',{exact:true})).toBeVisible();
    await page.getByLabel('最近搜索',{exact:true}).locator('button').first().focus();
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('最近搜索',{exact:true})).toHaveCount(0);
    await expect(searchbox).toBeFocused();

    // Filtered list scrolled down -> A -> keyboard "跳到正文" (#main) -> related B -> "返回列表" returns straight to filtered list & scroll position.
    await visit(page,web.origin+'/?category=agents');
    const linkA=page.getByRole('link',{name:'用 Claude 构建系统',exact:true});
    await linkA.scrollIntoViewIfNeeded();
    const listScroll=await page.evaluate(()=>window.scrollY);
    assert.ok(listScroll>800);
    await linkA.click();
    await expect(page).toHaveURL(/\/items\/article-a/);
    await expect(page.getByRole('heading',{level:1,name:'用 Claude 构建系统'})).toBeFocused();
    const skipLink=page.getByRole('link',{name:'跳到正文',exact:true});
    await skipLink.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/items\/article-a#main$/);
    await page.getByRole('link',{name:'Article B',exact:true}).click();
    await expect(page).toHaveURL(/\/items\/article-b/);
    await page.getByRole('link',{name:'返回列表',exact:true}).click();
    await expect(page).toHaveURL(web.origin+'/?category=agents');
    await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeCloseTo(listScroll,0);
    // Direct open A -> related B -> "返回列表" navigates to "/" instead of stepping back to A.
    const directPage=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    await visit(directPage,web.origin+'/items/article-a');
    await directPage.getByRole('link',{name:'Article B',exact:true}).click();
    await expect(directPage).toHaveURL(/\/items\/article-b/);
    await directPage.getByRole('link',{name:'返回列表',exact:true}).click();
    await expect(directPage).toHaveURL(web.origin+'/');
    await directPage.close();

    // After reloading an article opened from a filtered list, middle-clicking "返回列表" opens the filtered list (not "/").
    const reloadContext=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    const reloadPage=await reloadContext.newPage();
    await visit(reloadPage,web.origin+'/?q=needle');
    await reloadPage.getByRole('link',{name:'用 Claude 构建系统',exact:true}).click();
    await expect(reloadPage).toHaveURL(/\/items\/article-a\?q=needle/);
    await reloadPage.reload({waitUntil:'domcontentloaded'});
    const backAfterReload=reloadPage.getByRole('link',{name:'返回列表',exact:true});
    await expect(backAfterReload).toHaveAttribute('href','/?q=needle');
    const [middleTab]=await Promise.all([reloadContext.waitForEvent('page'),backAfterReload.click({button:'middle'})]);
    await expect(middleTab).toHaveURL(web.origin+'/?q=needle');
    await middleTab.close();
    await backAfterReload.click();
    await expect(reloadPage).toHaveURL(web.origin+'/?q=needle');
    await reloadContext.close();

    // Sticky search stepper in short 900x480 window keeps active match below sticky collapsible outline.
    await page.setViewportSize({width:900,height:480});
    await visit(page,web.origin+'/items/article-a?q=needle');
    const shortSearchBar=page.getByRole('region',{name:'搜索定位',exact:true});
    for(let i=0;i<5;i++)await shortSearchBar.getByRole('button',{name:'下一处匹配',exact:true}).click();
    const shortClearance=await page.evaluate(()=>{
      const bar=document.querySelector<HTMLElement>('.article-search-context')?.getBoundingClientRect();
      const toolbar=document.querySelector<HTMLElement>('.article-reading-toolbar')?.getBoundingClientRect();
      const hl=CSS.highlights?.get('article-search-current');
      const range=hl?[...hl][0] as Range|undefined:undefined;
      const rect=range?.getBoundingClientRect();
      return {barBottom:bar?.bottom??0,toolbarBottom:toolbar?.bottom??0,matchTop:rect?.top??-1,matchBottom:rect?.bottom??-1,vh:window.innerHeight};
    });
    assert.ok(shortClearance.toolbarBottom>shortClearance.barBottom,'sticky outline toolbar sits below sticky search bar at 900x480');
    assert.ok(shortClearance.matchTop>=shortClearance.toolbarBottom+4,`active match top (${shortClearance.matchTop}) must clear sticky outline bottom (${shortClearance.toolbarBottom})`);
    assert.ok(shortClearance.matchBottom<=shortClearance.vh,'active match stays within short viewport');

    // Sticky search stepper in long article & 1280px collapsible outline accessible name.
    await page.setViewportSize({width:1280,height:900});
    await visit(page,web.origin+'/items/article-a?q=needle');
    await page.getByLabel('展开文章目录',{exact:true}).click();
    await expect(page.getByRole('navigation',{name:'折叠文章目录',exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    const searchBar=page.getByRole('region',{name:'搜索定位',exact:true});
    await expect(searchBar).toContainText('当前页面 40 处匹配');
    for(let i=0;i<36;i++)await searchBar.getByRole('button',{name:'下一处匹配',exact:true}).click();
    await expect(searchBar).toContainText('36 / 40');
    const barBox=await searchBar.boundingBox();
    assert.ok(barBox&&barBox.y>=0&&barBox.y<20,'search stepper stays stuck at viewport top at match 36');
    assert.ok(await page.evaluate(()=>window.scrollY)>2000);

    // Lightbox continuous normal wheel zoom (in & out) + 1st keyboard open/Escape focus return.
    await page.setViewportSize({width:1440,height:900});
    const thumb=page.getByRole('button',{name:'查看大图：Wheel test diagram',exact:true});
    await thumb.scrollIntoViewIfNeeded();
    await thumb.focus();
    await page.keyboard.press('Enter');
    const dialog=page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button',{name:'放大图片',exact:true})).toBeEnabled();
    const ratio=()=>dialog.getByRole('status',{name:'图片缩放比例',exact:true}).textContent().then(t=>Number(t?.replace('%','')));
    const fitPct=await ratio();
    const stage=dialog.getByRole('region',{name:'可滚动图片',exact:true});
    const box=(await stage.boundingBox())!;
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.wheel(0,-120);
    await expect.poll(ratio).toBeGreaterThan(fitPct);
    const step1=await ratio();
    await page.mouse.wheel(0,-120);
    await expect.poll(ratio).toBeGreaterThan(step1);
    const step2=await ratio();
    await page.mouse.wheel(0,120);
    await expect.poll(ratio).toBeLessThan(step2);
    await page.mouse.wheel(0,120);
    await expect.poll(ratio).toBe(fitPct);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(thumb).toBeFocused();
  }finally{await browser.close();await web?.stop();}
});

test('article references are lazy, reversible and resolve individual original links in translated reading',async()=>{
  const ref=(id:string,title:string)=>({id,title,source:'Reference source',publishedAt:null,discoveredAt:'2026-10-06T00:00:00Z'});
  const first=ref('first','引用出处'),second=ref('second','被引文章'),shared=ref('other','共同资料');
  const a='a'.repeat(64),b='b'.repeat(64);
  const contexts=[{key:a,anchor:'one',before:'See ',after:'.',fragment:'#one'},{key:b,anchor:'two',before:'Compare ',after:' here.',fragment:'#two'}];
  const paragraphs='<p>一些正文。</p>'.repeat(26);
  const source=itemDetail({id:first.id,title:first.title,references:{outgoing:[second],incoming:[second],positions:{[a]:0,[b]:1}},
    body:{html:'<p><a href="https://example.org/study#one">第一处</a></p>'+paragraphs+'<p>参照<a href="https://example.org/study#two">第二处</a>。</p>'+paragraphs,
      outline:[],complete:true,contentLanguage:'zh',language:'translation',readingMinutes:1,parallel:[{block:27,original:'Compare two here.'}]}});
  const target=itemDetail({id:second.id,title:second.title,bodyHtml:paragraphs,references:{outgoing:[first,shared],incoming:[first],positions:{}}});
  let calls=0,denied=false;
  const web=await startWebServer(fakeApi((url,res)=>{
    if(url.pathname==='/api/site/items/first')return source;
    if(url.pathname==='/api/site/items/second')return target;
    if(url.pathname==='/api/site/items/first/references/second'){
      calls++;
      if(calls===1){res.statusCode=503;return {};}
      if(denied){res.statusCode=404;return {};}
      return {source:first,target:second,contexts};
    }
    if(url.pathname==='/api/site/items/second/discussions')return {items:[
      {kind:'shared',article:ref('compare','比较研究'),target:shared,here:contexts[0],there:{...contexts[1],card:true,before:'',after:' A field report on long tasks.'}},
      {kind:'mention',article:ref('mention','另一篇讨论'),title:second.title,before:'谈到',after:'的方法。'}]};
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1280,height:820},reducedMotion:'reduce'});
    await visit(page,web.origin+'/items/second');
    const section=page.getByRole('region',{name:'文章联系'});
    const incoming=section.getByRole('button',{name:/引用本文.*1/});
    await expect(incoming).toHaveCount(0);assert.equal(calls,0);
    const timeline=page.getByRole('region',{name:'关联时间线'}),toggle=section.getByRole('button',{name:'按时间查看'});
    await toggle.click();
    await expect(timeline.getByRole('listitem')).toHaveCount(3);
    await expect(timeline.getByRole('link',{name:first.title})).toHaveAccessibleDescription(/相互引用/);
    await toggle.click();
    await section.getByRole('button',{name:/查看全部引用.*2/}).click();
    await incoming.focus();await page.keyboard.press('Enter');
    await section.getByRole('button',{name:'重试'}).click();
    await expect(section).toContainText('相互引用');
    await expect(section).toContainText('Compare two here.');
    await expect(section).toContainText('#two');
    const jump=section.getByRole('link',{name:'定位第 2 处引用'});
    await jump.press('Enter');
    const body=page.getByRole('region',{name:'文章正文'});
    const link=body.getByRole('link',{name:'第二处'});
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport();
    await page.goBack();await expect(jump).toBeFocused();await expect(jump).toBeInViewport();
    await section.getByRole('button',{name:'相关讨论'}).click();
    await expect(section).toContainText('共同引用了 共同资料');
    await expect(section.getByRole('blockquote').filter({hasText:'链接卡片'})).toHaveText(/two A field report on long tasks/);
    await expect(section.getByRole('blockquote').first()).not.toContainText('链接卡片');
    await expect(section).toContainText('谈到被引文章的方法。');
    await visit(page,web.origin+'/items/first');
    await page.getByRole('button',{name:'逐段对照'}).click();
    await section.getByRole('button',{name:/查看全部引用/}).click();
    await jump.click();await expect(link).toBeFocused();await expect(link).toBeInViewport();
    await expect(body.getByText('Compare two here.')).toBeVisible();
    await page.goBack();await expect(jump).toBeInViewport();
    denied=true;await jump.click();
    await expect(page.getByText(/引用已更改或文章已不可见/).first()).toBeVisible();
    await expect(link).not.toBeFocused();
    await visit(page,web.origin+'/items/first#cite-second.'+'c'.repeat(64));
    denied=false;await page.reload();
    await expect(page.getByText(/正文已更新或当前版本无法对应/)).toBeVisible();
    await expect(link).not.toBeFocused();
  }finally{await browser.close();await web.stop();}
});

test('a missing reference in a group deep link never opens or requests a different excerpt',async()=>{
  const article={id:'existing',title:'仍可阅读的文章',source:'Source',publishedAt:null,discoveredAt:'2026-10-04T08:00:00Z'};
  const pageItem=itemDetail({id:'current',title:'当前文章',references:{incoming:[article],outgoing:[article],positions:{}}});
  const requests:string[]=[];
  const web=await startWebServer(fakeApi(url=>{
    if(url.pathname==='/api/site/items/current')return pageItem;
    if(url.pathname.includes('/references/')){
      requests.push(url.pathname);
      return {contexts:[{key:'e'.repeat(64),before:'This is ',anchor:'a link',after:'.',fragment:''}]};
    }
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1280,height:800}});
    const group=page.getByRole('region',{name:'文章联系'});
    for(const hash of ['incoming.withdrawn','outgoing.obsolete']){
      await visit(page,web.origin+'/items/current#'+hash);
      await expect(group.getByRole('status')).toContainText('这条引用已更改');
      await expect(group.getByRole('button',{name:/查看引文/})).toHaveAttribute('aria-expanded','false');
      await expect(group.getByRole('blockquote')).toHaveCount(0);
      assert.deepEqual(requests,[]);
    }
    await visit(page,web.origin+'/items/current#incoming');
    await expect(group.getByRole('blockquote')).toHaveText('This is a link.');
    assert.deepEqual(requests,['/api/site/items/existing/references/current']);
    await group.getByRole('button',{name:/收起引用.*1/}).click();
    await expect(group.getByRole('button',{name:'按时间查看'})).toBeVisible();
  }finally{await browser.close();await web.stop();}
});

test('recommendation limits, inline citations and the expanded return position work independently of complete references',async()=>{
  const rows=Array.from({length:13},(_,i)=>recommendation('dest'+i,'目标文章 '+i,Math.floor(i/3)));
  const web=await startWebServer(fakeApi(url=>{
    const id=url.pathname.split('/')[4]!;
    if(url.pathname.endsWith('/references/dest6'))return {contexts:[{key:'a'.repeat(64),anchor:'visible link',before:'See ',after:'.',fragment:''}]};
    if(url.pathname.includes('/references/'))return;
    if(url.pathname.startsWith('/api/site/items/dest'))return itemDetail({id,title:'下一篇'});
    if(url.pathname.startsWith('/api/site/items/count'))return itemDetail({id,title:'数量测试',bodyHtml:'<p>Long reading test.</p>'.repeat(50),
      related:rows.slice(0,Number(id.slice(5))),references:{positions:{},outgoing:rows,incoming:rows.slice(0,1)}});
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1280,height:720},reducedMotion:'reduce'});
    const group=page.getByRole('region',{name:'推荐阅读'}),items=group.getByRole('listitem');
    const extra=group.getByRole('button',{name:/更多推荐/});
    for(const n of [0,1,4,5,6,9,10,13]){
      await visit(page,web.origin+'/items/count'+n);
      await expect(group).toHaveCount(n?1:0);
      await expect(page.getByRole('button',{name:/查看全部引用.*13/})).toBeVisible();
      await expect(items).toHaveCount(Math.min(n,5));
      await expect(extra).toHaveCount(n>5?1:0);
      if(n<=5)continue;
      await expect(extra).toHaveText('更多推荐（'+(Math.min(n,10)-5)+'）');
      await extra.press('Enter');
      await expect(items).toHaveCount(Math.min(n,10));
      await expect(items.nth(5).getByRole('link')).toBeFocused();
      if(n===13)break;
      const collapse=group.getByRole('button',{name:'收起推荐'});
      await collapse.press('Enter');await expect(items).toHaveCount(5);await expect(extra).toBeFocused();
    }
    const seventh=items.nth(6);
    await seventh.getByRole('button',{name:/查看引文/}).click();
    await expect(seventh.getByRole('blockquote')).toHaveText('See visible link.');
    const next=seventh.getByRole('link',{name:'目标文章 6'});
    await next.evaluate(link=>link.scrollIntoView({block:'center'}));
    const before=await next.evaluate(link=>link.getBoundingClientRect().top);
    await next.press('Enter');await expect(page).toHaveURL(/items\/dest6$/);await page.goBack();
    await expect(items).toHaveCount(10);await expect(next).toBeFocused();
    await expect(seventh.getByRole('blockquote')).toHaveText('See visible link.');
    await expect.poll(()=>next.evaluate(link=>link.getBoundingClientRect().top).then(y=>Math.abs(y-before))).toBeLessThan(8);
    await page.getByRole('button',{name:/查看全部引用/}).click();
    const full=page.getByRole('region',{name:'文章联系'});
    await full.getByRole('button',{name:/显示更多/}).click();await full.getByRole('button',{name:/显示更多/}).click();
    await expect(full.getByRole('listitem')).toHaveCount(13);
    await full.getByRole('button',{name:'按时间查看'}).click();
    await expect(page.getByRole('region',{name:'关联时间线'}).getByRole('listitem')).toHaveCount(14);
  }finally{await browser.close();await web.stop();}
});

test('recommendation read markers only reorder close neighbours before interaction and clear on session expiry',async()=>{
  const rows=['已读首篇','其他研究','更弱的关联','未记录状态'].map((title,i)=>recommendation('private'+i,title,i<2?1:2));
  let requests=0,release=()=>{},pending=Promise.resolve(),active=true;
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname.startsWith('/api/site/items/'))return itemDetail({id:'test',title:'阅读标记',related:rows,bodyHtml:'<p>Test paragraph.</p>'.repeat(40)});
    if(!url.pathname.startsWith('/api/admin/'))return;
    if(!active||!req.headers.cookie?.includes('testowner=1')){res.statusCode=401;return {};}
    if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'fixture'};
    if(url.pathname==='/api/admin/reader/articles/test')return {state:{starred:false,status:'to-read',version:0},note:{text:'',version:0}};
    if(url.pathname.endsWith('/annotations'))return {items:[]};
    if(url.pathname==='/api/admin/reader/read-status'){
      requests++;await pending;return {read:['private0']};
    }
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1350,height:780}});
    const group=page.getByRole('region',{name:'推荐阅读'}),items=group.getByRole('listitem');
    const marks=group.getByText('已读',{exact:true});
    await visit(page,web.origin+'/items/test');
    await expect(items.first()).toContainText(rows[0]!.title);await expect(marks).toHaveCount(0);assert.equal(requests,0);
    await page.context().addCookies([{name:'testowner',value:'1',url:web.origin}]);
    await page.reload();await expect(marks).toHaveCount(1);
    await expect(items.first()).toContainText(rows[1]!.title);
    await expect(items.nth(1)).toContainText(rows[0]!.title);await expect(items.nth(1).getByText('已读',{exact:true})).toBeVisible();
    await expect(items.nth(2)).toContainText(rows[2]!.title);
    const count=requests;
    pending=new Promise<void>(resolve=>{release=resolve;});await page.reload();
    await expect.poll(()=>requests).toBeGreaterThan(count);
    await items.first().getByRole('link').focus();release();await expect(marks).toHaveCount(1);
    await expect(items.first()).toContainText(rows[0]!.title);
    const before=requests;
    pending=new Promise<void>(resolve=>{release=resolve;});
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await expect.poll(()=>requests).toBeGreaterThan(before);
    active=false;await page.evaluate(()=>window.dispatchEvent(new Event('admin-session-ended')));
    release();await expect(marks).toHaveCount(0);await expect(page.getByRole('region',{name:'站主私人阅读'})).toHaveCount(0);
    await page.waitForTimeout(150);await expect(marks).toHaveCount(0);
  }finally{release();await browser.close();await web.stop();}
});

test('recommendation return waits for slow private status before focusing the eighth item without storing the private order',async()=>{
  const rows=Array.from({length:10},(_,i)=>recommendation('entry'+i,'私测 '+i,Math.floor(i/3)));
  const web=await startWebServer(fakeApi(async(url)=>{
    if(url.pathname==='/api/site/items/owner')return itemDetail({id:'owner',title:'测试文章',bodyHtml:'<p>Reading.</p>'.repeat(42),related:rows});
    if(url.pathname.startsWith('/api/site/items/entry'))return itemDetail({id:url.pathname.split('/').at(-1)!,title:'下一篇'});
    if(url.pathname==='/api/admin/me')return {name:'Owner',csrf:'fixture'};
    if(url.pathname.endsWith('/annotations'))return {items:[]};
    if(url.pathname.startsWith('/api/admin/reader/articles/'))return {state:{starred:false,status:'to-read',version:0},note:{text:'',version:0}};
    if(url.pathname==='/api/admin/reader/read-status'){
      await new Promise(resolve=>setTimeout(resolve,300));
      return {read:['entry0','entry6']};
    }
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1350,height:700},reducedMotion:'reduce'});
    await page.context().addCookies([{name:'testowner',value:'1',url:web.origin}]);
    const region=page.getByRole('region',{name:'推荐阅读'}),items=region.getByRole('listitem');
    await visit(page,web.origin+'/items/owner');
    await expect(items.first()).toContainText('私测 1');
    await region.getByRole('button',{name:/更多推荐/}).click();
    const links=region.getByRole('link'),eighth=links.nth(7);
    await expect(eighth).toHaveText(/私测 8/);
    await eighth.evaluate(el=>el.scrollIntoView({block:'center'}));
    const top=await eighth.evaluate(el=>el.getBoundingClientRect().top);
    const order=await links.allTextContents();
    await eighth.click();await expect(page).toHaveURL(web.origin+'/items/entry8');
    await page.goBack();await expect(items).toHaveCount(10);
    await expect(region.getByText('已读',{exact:true})).toHaveCount(2);
    assert.deepEqual(await links.allTextContents(),order);
    await expect(eighth).toBeFocused();
    await expect.poll(()=>eighth.evaluate(el=>el.getBoundingClientRect().top).then(v=>Math.abs(v-top))).toBeLessThan(8);
    assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(history.state)),/entry0|entry6|私测/);
  }finally{await browser.close();await web.stop();}
});

test('linked previews preserve publisher clicks, real Tab navigation, selection and current evidence',async()=>{
  const one=recommendation('one','第一份资料'),two=recommendation('two','第二份资料');
  const firstKey='a'.repeat(64),secondKey='b'.repeat(64),outside='https://publisher.example/';
  const item=itemDetail({id:'source',title:'原文章',references:{outgoing:[one,two],incoming:[],positions:{[firstKey]:1,[secondKey]:2}},
    bodyHtml:'<p><a href="#above">前一个链接</a></p>'+'<p>长段落。</p>'.repeat(32)+
      '<p>请核对 <a href="'+outside+'one" target="_blank" rel="noreferrer">第一处</a> 和 <a href="'+outside+'two">第二处</a>。<a href="#below">后一个链接</a></p>'+
      '<p>长段落。</p>'.repeat(30)});
  let missing=false,slow=false,timeout=false,requests=0;
  const web=await startWebServer(fakeApi(async(url,res)=>{
    if(url.pathname==='/api/site/items/source')return item;
    if(url.pathname.startsWith('/api/site/items/source/preview/')){
      requests++;
      if(missing){res.statusCode=404;return {};}
      if(timeout)await new Promise<void>(resolve=>res.once('close',resolve));
      if(slow&&url.pathname.endsWith(firstKey))await new Promise(resolve=>setTimeout(resolve,900));
      return url.pathname.endsWith(firstKey)?one:two;
    }
    if(url.pathname.endsWith('/references/one'))return {contexts:[{key:firstKey,anchor:'第一处',before:'请核对 ',after:'.',fragment:''}]};
    if(url.pathname==='/api/site/items/one')return itemDetail({id:'one',title:'第一份资料'});
  }));
  const browser=await chromium.launch();
  try{
    const context=await browser.newContext({viewport:{width:1120,height:760},reducedMotion:'reduce'});
    let outbound=0;
    await context.route(outside+'**',route=>{outbound++;return route.fulfill({body:'publisher'});});
    const page=await context.newPage();
    const body=page.getByRole('region',{name:'文章正文'}),popup=page.getByRole('region',{name:'站内文章预览'});
    const first=body.getByRole('link',{name:'第一处'}),second=body.getByRole('link',{name:'第二处'});
    const inside=popup.getByRole('link',{name:'站内阅读'}),original=popup.getByRole('link',{name:'打开原文'});
    await visit(page,web.origin+'/items/source');assert.equal(requests,0);
    await body.getByRole('link',{name:'前一个链接'}).focus();await page.keyboard.press('Tab');
    await expect(first).toBeFocused();await expect(popup).toContainText(one.title);await expect(popup).toBeInViewport({ratio:1});
    await page.keyboard.press('Tab');await expect(inside).toBeFocused();
    await page.keyboard.press('Tab');await expect(original).toBeFocused();await expect(original).toHaveAttribute('href',outside+'one');
    await page.keyboard.press('Escape');await expect(popup).toHaveCount(0);await expect(first).toBeFocused();
    await page.keyboard.press('Tab');await expect(second).toBeFocused();await expect(popup).toContainText(two.title);
    await page.keyboard.press('Tab');await page.keyboard.press('Tab');await page.keyboard.press('Tab');
    await expect(body.getByRole('link',{name:'后一个链接'})).toBeFocused();
    await first.hover();await expect(popup).toContainText(one.title);await inside.hover();await page.waitForTimeout(350);await expect(popup).toBeVisible();
    await page.mouse.wheel(0,150);await expect(popup).toHaveCount(0);
    slow=true;const count=requests;
    await first.hover();await expect.poll(()=>requests).toBeGreaterThan(count);
    await second.hover();await expect(popup).toContainText(two.title);await page.waitForTimeout(800);await expect(popup).toContainText(two.title);
    await body.locator('p').filter({hasText:'请核对'}).evaluate(el=>document.getSelection()!.selectAllChildren(el));
    await expect(popup).toHaveCount(0);await expect(page.getByRole('group',{name:'选中文字操作'})).toBeVisible();
    await page.evaluate(()=>document.getSelection()!.removeAllRanges());await page.mouse.move(0,0);
    slow=false;timeout=true;
    const aborted=page.waitForEvent('requestfailed',{predicate:req=>req.url().includes('/preview/'),timeout:8000});
    await first.hover();await aborted;await expect(popup).toHaveCount(0);
    await page.mouse.move(0,0);await page.waitForTimeout(220);
    timeout=false;missing=true;const prior=requests;
    await first.hover();await expect.poll(()=>requests).toBeGreaterThan(prior);
    await expect(popup).toHaveCount(0);assert.equal(outbound,0);
    const publisher=page.waitForEvent('popup');await first.click();
    const external=await publisher;await external.waitForLoadState();assert.equal(external.url(),outside+'one');await external.close();
    assert.equal(outbound,1);missing=false;
    await visit(page,web.origin+'/items/source#cite-one.'+firstKey);await expect(first).toBeFocused();
    await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab');
    await expect(popup).toContainText(one.title);await inside.click();await expect(page).toHaveURL(web.origin+'/items/one');
  }finally{await browser.close();await web.stop();}
});

test('linked previews stay beside the hovered line of a wrapped anchor at both viewport edges',async()=>{
  const key='d'.repeat(64),destination=recommendation('target','分行链接的站内目标');
  const item=itemDetail({id:'wrap',title:'分行测试',references:{incoming:[],outgoing:[destination],positions:{[key]:0}},
    bodyHtml:'<p>Long article.</p>'.repeat(26)+
      '<p style="width:560px"><span style="display:inline-block;width:492px"></span><a href="https://example.org/target">Ralph Wiggum</a></p>'+
      '<p>Long article.</p>'.repeat(24)});
  const web=await startWebServer(fakeApi(url=>{
    if(url.pathname.endsWith('/preview/'+key))return destination;
    if(url.pathname==='/api/site/items/wrap')return item;
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1170,height:790},reducedMotion:'reduce'});
    await visit(page,web.origin+'/items/wrap');
    const link=page.getByRole('link',{name:'Ralph Wiggum'}),preview=page.getByRole('region',{name:'站内文章预览'});
    for(const index of [0,1]){
      const point=await link.evaluate((el,n)=>{
        const line=el.getClientRects()[n]!;
        window.scrollBy({top:line.top-(n===0?100:innerHeight-68),behavior:'instant'});
        const rect=el.getClientRects()[n]!;
        return {x:rect.left+rect.width/2,y:rect.top+rect.height/2};
      },index);
      await page.waitForTimeout(100);await page.mouse.move(point.x,point.y);
      await expect(preview).toBeInViewport({ratio:1});
      const box=await preview.boundingBox();assert(box);
      assert.ok(box.x<=point.x&&box.x+box.width>=point.x);
      assert.ok(index===0?box.y>point.y:box.y+box.height<point.y);
      const inside=preview.getByRole('link',{name:'站内阅读'}),target=await inside.boundingBox();assert(target);
      await page.mouse.move(target.x+target.width/2,target.y+target.height/2,{steps:22});
      await page.waitForTimeout(220);await expect(inside).toBeVisible();
      await page.keyboard.press('Escape');await expect(preview).toHaveCount(0);
    }
  }finally{await browser.close();await web.stop();}
});
