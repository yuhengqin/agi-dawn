import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, webkit, expect } from "./browser.ts";
import { fakeApi, feedItem, itemDetail, readerPage, startWebServer, visit, type WebServer } from "./web-server.ts";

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
        return feedbackRequests === 1 ? { detail: "请稍后再试" } : feedbackRequests===2 ? {id:0} : { id: 42 };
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
    await expect(feedback.getByRole("alert")).toContainText("提交结果未确认");
    await expect(message).toHaveValue("弹窗反馈草稿");await expect(screenshot).toBeVisible();
    await feedback.getByRole("button", { name: "发送反馈" }).click();
    await expect(feedback).toContainText("#42");
    assert.equal(feedbackRequests, 3);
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
