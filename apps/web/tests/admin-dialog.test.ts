import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, webkit, expect } from "./browser.ts";
import type { AdminSettings, Timestamp } from "@agidawn/contracts/admin";
import { fakeApi, startWebServer, visit, type WebServer } from "./web-server.ts";
import type { IncomingMessage } from "node:http";

const stamp="2026-11-12T00:00:00.000Z",nextStamp="2026-11-12T00:01:00.000Z";
function owner(url:URL) {
  if(url.pathname==="/api/admin/me")return {name:"Owner",csrf:"fixture",dev:false};
  if(url.pathname==="/api/admin/nav-counts")return {runs:2};
}
async function jsonBody(req:IncomingMessage){
  let text="";
  for await(const part of req)text+=part;
  return JSON.parse(text);
}

test("each receipt needs a fresh billing choice and reason, including after cancellation",async()=>{
  const commands:unknown[]=[];
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==="/api/admin/runs")return {checkedAt:stamp,queues:[],processes:[],jobs:[],failedJobs:[],lagging:[],errors:[],retrying:{count:0},timeline:[],ingest:[],modules:{},
      receipts:{awaiting:2,counts:{unknown:2},issues:[1,2].map(id=>({id,status:"unknown",service:"model",purpose:"translation",error:"E".repeat(170)}))}};
    if(url.pathname.endsWith("/release")){
      commands.push(await jsonBody(req));
      if(commands.length===1){res.statusCode=409;return {detail:"需要核对"};}
      return {id:2,status:"failed",requeued:true};
    }
    return owner(url);
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1366,height:860}});
    await visit(page,web.origin+"/admin/runs");
    const open=page.getByRole("button",{name:"核对",exact:true}),dialog=page.getByRole("dialog");
    const billed=dialog.getByRole("combobox"),reason=dialog.getByRole("textbox"),submit=dialog.getByRole("button",{name:"记录并放行"});
    for(const width of [1280,1366,1440]){
      await page.setViewportSize({width,height:860});
      await expect(open.first()).toBeInViewport({ratio:1});
    }
    await open.first().click();await expect(billed).toHaveValue("");
    await billed.selectOption("true");await expect(submit).toBeDisabled();await reason.fill("第一张");
    await page.keyboard.press("Escape");await open.last().click();
    await expect(billed).toHaveValue("");await expect(reason).toHaveValue("");
    await reason.fill("第二张");await expect(submit).toBeDisabled();
    await billed.selectOption("false");await submit.click();await expect(submit).toBeDisabled();
    await expect(dialog.getByRole("alert")).toContainText("需要核对");
    await expect(page.getByRole("status",{name:"操作提示"})).toHaveText("需要核对");
    await expect(reason).toHaveValue("第二张");await expect(billed).toHaveValue("false");
    assert.deepEqual(commands,[{billed:false,note:"第二张"}]);
    await dialog.getByRole("button",{name:"取消"}).click();await open.last().click();
    await expect(billed).toHaveValue("");await expect(reason).toHaveValue("");
    await reason.fill("核对依据");await billed.selectOption("false");await expect(submit).toBeDisabled();
    await dialog.getByRole("button",{name:"重新核对回执"}).click();
    await expect(billed).toHaveValue("");await expect(reason).toHaveValue("核对依据");
    await billed.selectOption("true");await expect(submit).toBeEnabled();
    await submit.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(/已新建正文任务，执行结果待核对/)).toBeVisible();
    await expect(page.getByRole("link",{name:"查看放行记录"})).toHaveAttribute("href","/admin/audit?action=receipt.release&subject=receipt%3A2");
    assert.deepEqual(commands[1],{billed:true,note:"核对依据"});
  }finally{await browser.close();await web.stop();}
});

test("an expired session during filtering clears edits and signs back into the filtered HTML page",async()=>{
  let expired=false,logins=0;
  const gate=Promise.withResolvers<void>();
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==="/api/auth/options")return {password:true,feishu:false};
    if(url.pathname==="/api/auth/password"&&req.method==="POST"){
      let body="";
      for await(const chunk of req)body+=chunk;
      logins++;
      await gate.promise;
      expired=false;
      res.writeHead(303,{Location:new URLSearchParams(body).get("return")??"/admin"});
      return res.end();
    }
    if(expired&&url.pathname.startsWith("/api/admin/")){res.statusCode=401;return {};}
    if(url.pathname==="/api/admin/feedback")return {rows:[{id:7,content:"Private sample",note:"",status:"new",created_at:stamp,updated_at:stamp}],counts:{new:1},bans:[],page:1};
    return owner(url);
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();await visit(page,web.origin+"/admin/feedback");
    await page.getByLabel("处理备注").fill("Private draft");
    expired=true;
    await page.getByRole("link",{name:/新反馈/}).click();
    await expect(page).toHaveURL(/\/admin\/login\?/);
    const password=page.getByLabel("管理员密码",{exact:true});
    await expect(password).toBeVisible();
    assert.ok(!(await page.content()).includes("Private draft"));
    const target="/admin/feedback?status=new";
    assert.equal(new URL(page.url()).searchParams.get("return"),target);
    const documentTarget=target+"&q=a%26b";
    const direct=await page.request.get(web.origin+documentTarget,{maxRedirects:0});
    const login=new URL(direct.headers().location!,web.origin);
    assert.equal(login.pathname,"/api/auth/login");
    assert.equal(login.searchParams.get("return"),documentTarget);
    await expect(page.getByText(/登录已失效/)).toBeVisible();
    await password.fill(crypto.randomUUID());
    try{
      // Locator actions wait for navigation, so inspect the pending form in the submitting document.
      const state=await page.evaluate(async()=>{
        const form=document.querySelector("form")!;
        form.requestSubmit();
        await Promise.resolve();
        const button=form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
        const accepted=form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        return {accepted,disabled:button.disabled,text:button.textContent?.trim()};
      });
      assert.deepEqual(state,{accepted:false,disabled:true,text:"登录中…"});
      await expect.poll(()=>logins).toBe(1);
    }finally{gate.resolve();}
    await expect(page).toHaveURL(web.origin+target);
    assert.equal(logins,1);
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByLabel("处理备注")).toHaveValue("");
  }finally{await browser.close();await web.stop();}
});

test("feedback moderation waits for one response and keeps a rejected reason",async()=>{
  let calls=0;
  const gates=Array.from({length:4},()=>Promise.withResolvers<void>());
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==="/api/admin/feedback")return {
      rows:[{id:7,content:"Sample",source_hash:"demo",email:"sample@example.org",note:"",status:"new",created_at:stamp,updated_at:stamp}],
      counts:{new:1},bans:[{source_hash:"other",created_at:stamp}],page:1};
    if(req.method!=="GET"&&url.pathname.includes("/feedback")){
      await gates[calls++]!.promise;res.statusCode=503;return {detail:"暂时无法处理"};
    }
    return owner(url);
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();await visit(page,web.origin+"/admin/feedback");
    await page.getByText("更多操作",{exact:true}).click();
    const dialog=page.getByRole("dialog");
    for(const [index,name] of ["删除资料","封禁来源","临时封禁邮箱","解除"].entries()){
      const trigger=page.getByRole("button",{name,exact:true});
      if(index<3){await trigger.click();await dialog.getByRole("textbox").fill("处理依据");}
      const submit=index<3?dialog.locator("button[type=submit]"):trigger;
      await submit.click();await expect(submit).toBeDisabled();await expect(submit).toHaveAttribute("aria-busy","true");
      await submit.press("Enter");await expect.poll(()=>calls).toBe(index+1);
      gates[index]!.resolve();
      await expect((index<3?dialog:page).getByRole("alert")).toContainText("暂时无法处理");
      if(index<3){await expect(dialog.getByRole("textbox")).toHaveValue("处理依据");await page.keyboard.press("Escape");}
    }
    assert.equal(calls,4);
  }finally{for(const gate of gates)gate.resolve();await browser.close();await web.stop();}
});

test("temporary identity failure keeps feedback edits and a failed refresh cannot revive erased details",async()=>{
  let meOffline=false,unavailable=false;
  const web=await startWebServer(fakeApi(async(url,res)=>{
    if(url.pathname==="/api/admin/me"&&meOffline){res.statusCode=503;return {};}
    if(url.pathname==="/api/admin/feedback/7/erase"){unavailable=true;return {erased:true};}
    if(url.pathname==="/api/admin/feedback"){
      if(unavailable){res.statusCode=503;return {};}
      return {rows:[{id:7,content:"Private sample",email:"sample@example.org",note:"",status:"new",created_at:stamp,updated_at:stamp}],counts:{new:1},bans:[],page:1};
    }
    return owner(url);
  }));
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage();
    await visit(page,web.origin+"/admin/feedback");
    const note=page.getByLabel("处理备注"),retry=page.getByRole("button",{name:"重试加载"});
    await note.fill("核对中的草稿");
    meOffline=true;
    await page.getByRole("link",{name:/新反馈/}).click();
    await expect(retry).toBeVisible();
    await expect(page.getByRole("navigation",{name:"后台导航"})).toBeVisible();
    await expect(note).toBeHidden();
    meOffline=false;await retry.click();await expect(note).toBeVisible();await expect(note).toHaveValue("核对中的草稿");
    await page.getByText("更多操作",{exact:true}).click();
    await page.getByRole("button",{name:"删除资料"}).click();
    const dialog=page.getByRole("dialog");
    await expect(dialog).toContainText("#7");
    await dialog.getByRole("textbox").fill("fixture");
    await dialog.getByRole("button",{name:"删除",exact:true}).click();
    await expect(retry).toBeVisible();
    await expect(page.getByText("Private sample")).toHaveCount(0);
    await expect(page.getByText("sample@example.org")).toHaveCount(0);
    await expect(note).toHaveValue("核对中的草稿");
  }finally{await browser.close();await web.stop();}
});

test("temporarily restricted publications can still be explicitly withdrawn",async()=>{
  const commands:unknown[]=[];
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname.endsWith("/limited/rerun"))return {jobId:null};
    if(url.pathname==="/api/admin/content/limited")return {article:{id:"limited",title:"受限文章",body_issues:[]},
      publication:{title:"受限文章",tags:[],visibility:"withdrawn",eligible:false},override:{visibility:commands.length?"withdrawn":null,version:3}};
    if(url.pathname.endsWith("/visibility")){commands.push(await jsonBody(req));return {ok:true};}
    return owner(url);
  }));
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage();await visit(page,web.origin+"/admin/content/limited");
    await page.getByRole("button",{name:"重新提取正文"}).click();
    await expect(page.getByText(/正文任务提交结果未确认/)).toBeVisible();
    await expect(page.getByRole("link",{name:"查看运行情况"})).toHaveAttribute("href","/admin/runs");
    const withdraw=page.getByRole("button",{name:"下架",exact:true});
    await page.getByLabel("状态修改原因").fill("编辑决定");await withdraw.click();
    await expect(page.getByRole("dialog")).toContainText("未设置 → 已下架");
    await page.getByRole("button",{name:"确认下架"}).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText(/当前：已下架 · 人工决定：已下架/)).toBeVisible();
    assert.deepEqual(commands,[{visibility:"withdrawn",version:3,reason:"编辑决定"}]);
  }finally{await browser.close();await web.stop();}
});

test("server field problems stay with a source draft and a failed QR upload can reuse the selected file",async()=>{
  const uploads:unknown[]=[];
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==="/api/admin/sources/preview"){res.statusCode=400;return {detail:"config.feedUrl: 无法读取订阅地址"};}
    if(url.pathname==="/api/admin/content/validate")return {article:{id:"validate",title:"原题",body_issues:[]}};
    if(url.pathname.endsWith("/override")){res.statusCode=400;return {detail:"fields.title: 请核对标题长度; fields.summary: 请核对摘要内容"};}
    if(url.pathname==="/api/admin/settings")return {contact:{},budgets:[]};
    if(url.pathname==="/api/admin/settings/contact-qr"){
      uploads.push(await jsonBody(req));
      if(uploads.length===1){res.statusCode=503;return {detail:"暂时无法上传"};}
      return {wechatQr:"/contact/example.png"};
    }
    return owner(url);
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();await visit(page,web.origin+"/admin/sources/new");
    const input=page.getByLabel("RSS 订阅地址");
    await input.fill("https://example.org/rss");
    await page.getByRole("button",{name:"预览抓取"}).click();
    await expect(page.getByRole("alert")).toContainText("无法读取订阅地址");
    await expect(input).toHaveValue("https://example.org/rss");
    await expect(input).toHaveAttribute("aria-invalid","true");
    await input.fill("https://example.org/changed");
    await expect(page.getByRole("alert")).toHaveCount(0);
    const content=await browser.newPage();await visit(content,web.origin+"/admin/content/validate");
    const title=content.getByLabel("标题",{exact:true}),summary=content.getByLabel("来源摘要");
    await title.fill("待核对的标题");await summary.fill("待核对的摘要");await content.getByLabel("修正原因").fill("测试");
    await content.getByRole("button",{name:"保存修正"}).click();
    await expect(title).toHaveAttribute("aria-invalid","true");
    await expect(summary).toHaveAttribute("aria-invalid","true");
    await expect(summary).toHaveValue("待核对的摘要");
    await expect(content.getByRole("alert").filter({hasText:"请核对标题长度"})).toContainText("来源摘要：请核对摘要内容");
    await expect(content.locator("body")).not.toContainText("fields.");
    const settings=await browser.newPage();await visit(settings,web.origin+"/admin/settings");
    await settings.getByText("联系二维码（关于页暂不展示）").click();
    await settings.getByLabel("微信公众号二维码图片").setInputFiles({name:"local.png",mimeType:"image/png",buffer:Buffer.from("fixture")});
    await expect(settings.getByRole("alert")).toContainText("暂时无法上传");
    await settings.getByRole("button",{name:"重试上传"}).click();
    await expect.poll(()=>uploads.length).toBe(2);assert.deepEqual(uploads[0],uploads[1]);
    await expect(settings.getByRole("alert")).toHaveCount(0);
  }finally{await browser.close();await web.stop();}
});

test("five admin editors protect departure, recover failed filters and forget drafts on expiry",async()=>{
  let fail=false,expired=false;
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    const path=url.pathname;
    if(expired&&path==="/api/admin/me"){res.statusCode=401;return {};}
    if(path==="/api/admin/content/art")return {article:{id:"art",title:"原题",source_id:"demo",body_issues:[]}};
    if(path==="/api/admin/sources/demo")return {source:{id:"demo",name:"示例",kind:"rss",tags:[],tier:"T2",participation_mode:"editorial",
      interval_minutes:15,config:{feedUrl:"https://example.org/rss"},updated_at:stamp},items:[],runs:[],history:[],stats:{total:0,last7d:0}};
    if(path==="/api/admin/feedback"){
      if(fail){res.statusCode=503;return {};}
      return {rows:[{id:1,created_at:stamp,updated_at:stamp,status:"new",content:"反馈正文"}],counts:{new:1},bans:[],page:1};
    }
    if(path==="/api/admin/settings")return {contact:{},budgets:[{service:"test",per_minute:1,per_hour:2,per_day:3,updated_at:stamp}]};
    if(path==="/api/admin/audit")return {rows:[],page:1};
    if(path==="/api/admin/sources"&&req.method==="POST")return {created:true,source:{id:"demo"}};
    return owner(url);
  }));
  const browser=await chromium.launch();
  try{
    for(const [path,label,value] of [["content/art","标题","编辑标题"],["sources/new","名称","新来源"],["sources/demo","名称","草稿名称"],["settings","test 每分钟","15"],["feedback","处理备注","处理草稿"]] as const){
      const page=await browser.newPage();
      await visit(page,web.origin+"/admin/"+path);
      const field=page.getByLabel(label,{exact:true});
      await field.fill(value);
      await expect.poll(()=>page.evaluate(()=>!window.dispatchEvent(new Event("beforeunload",{cancelable:true})))).toBe(true);
      const dismissed=page.waitForEvent("dialog").then(async d=>{assert.equal(d.type(),"confirm");await d.dismiss();});
      await page.getByRole("link",{name:"审计记录"}).click();await dismissed;
      await expect(field).toHaveValue(value);
      if(path==="sources/new"){
        await page.getByLabel("ID",{exact:false}).first().fill("demo");
        await page.getByLabel("RSS 订阅地址").fill("https://example.org/rss");
        await page.getByRole("button",{name:"创建",exact:true}).click();
        await page.getByRole("button",{name:"确认创建"}).click();
        await expect(page).toHaveURL(/sources\/demo$/);
        await expect.poll(()=>page.evaluate(()=>window.dispatchEvent(new Event("beforeunload",{cancelable:true})))).toBe(true);
      }
      if(path==="feedback"){
        fail=true;
        await page.getByLabel("搜索反馈").fill("关键字");
        await page.getByRole("link",{name:/处理中/}).click();
        await expect(page.getByRole("button",{name:"重试加载"})).toBeVisible();
        await expect(page.getByLabel("搜索反馈")).toHaveValue("关键字");
        await expect(field).toHaveValue(value);
        fail=false;
        await page.getByRole("button",{name:"重试加载"}).click();
        await expect(page.getByRole("button",{name:"重试加载"})).toHaveCount(0);
        await expect(field).toHaveValue(value);
        expired=true;
        await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
        await expect(page).toHaveURL(/admin\/login/);
        assert.ok(!(await page.content()).includes(value));
      }
      await page.close();
    }
  }finally{await browser.close();await web.stop();}
});

test("retry stays disabled without group versions and never falls back to the old command after rollback",async()=>{
  let version:string|undefined;
  const writes:string[]=[];
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==="/api/admin/runs")return {checkedAt:stamp,queues:[],processes:[],jobs:[],failedJobs:[],lagging:[],
      errors:[{error:"same error",n:3,example:"demo",last:stamp,version}],retrying:{count:0},timeline:[],ingest:[],modules:{},receipts:{counts:{},issues:[]}};
    if(req.method==="POST"){
      writes.push(url.pathname);
      if(url.pathname==="/api/admin/processing/requeue")return {requeued:99};
      res.statusCode=404;return {};
    }
    return owner(url);
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();
    const all=page.getByRole("button",{name:"重试所列全部",exact:true}),single=page.getByRole("button",{name:"重新处理",exact:true});
    for(version of [undefined,"","xyz","z".repeat(64)]){
      await visit(page,web.origin+"/admin/runs");
      await expect(all).toBeDisabled();await expect(single).toBeDisabled();
      await expect(page.getByRole("alert")).toContainText("刷新页面");
    }
    assert.deepEqual(writes,[]);
    version="a".repeat(64);await visit(page,web.origin+"/admin/runs");
    await all.click();
    version=undefined;
    const dialog=page.getByRole("dialog"),confirm=dialog.getByRole("button",{name:"重新处理"});
    await dialog.getByRole("textbox").fill("核对范围");await confirm.click();
    await expect(dialog.getByRole("alert")).toContainText("刷新页面");await expect(confirm).toBeDisabled();
    assert.deepEqual(writes,["/api/admin/processing/requeue-confirmed"]);
  }finally{await browser.close();await web.stop();}
});

test("run totals and retry confirmation are independent of the forty receipt details", async () => {
  const groups = [{error:"E".repeat(120),n:3,version:"a".repeat(64)}, {error:"",n:1,version:"b".repeat(64)}];
  const commands:unknown[]=[];
  const web=await startWebServer(fakeApi(async(url,_res,req)=>{
    if(url.pathname==="/api/admin/nav-counts")return {runs:43};
    if(url.pathname==="/api/admin/runs")return {checkedAt:stamp,queues:[],processes:[],jobs:[],failedJobs:[],lagging:[],errors:groups,
      retrying:{count:0},timeline:[],ingest:[],modules:{},receipts:{counts:{unknown:7},awaiting:43,issues:Array.from({length:40},(_,id)=>({id,status:"unknown",service:"model",purpose:"translation"}))}};
    if(url.pathname==="/api/admin/processing/requeue-confirmed"){commands.push(await jsonBody(req));return {requeued:4,queued:3};}
    return owner(url);
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1280,height:760}});
    await visit(page,web.origin+"/admin/runs");
    await expect(page.getByRole("link",{name:/运行.*43/})).toBeVisible();
    await expect(page.getByText("待核对回执").locator("..")).toContainText("43");
    const retry=page.getByRole("button",{name:"重新处理",exact:true}).last();
    await retry.scrollIntoViewIfNeeded();
    await expect(retry).toBeInViewport({ratio:1});
    await retry.click();
    const dialog=page.getByRole("dialog");
    await expect(dialog).toContainText("1 组、1 篇");
    await page.keyboard.press("Escape");
    await page.getByRole("button",{name:"重试所列全部"}).click();
    await expect(dialog).toContainText("2 组、4 篇");
    await expect(dialog).toContainText("可能产生费用");
    await dialog.getByRole("textbox").fill("确认");
    await dialog.getByRole("button",{name:"重新处理"}).click();
    await expect(page.getByText(/已重置 4 篇，其中 3 篇/)).toBeVisible();
    await expect(page.getByRole("link",{name:"查看仍处理失败的文章"})).toHaveAttribute("href","/admin/content?issue=failed");
    assert.deepEqual(commands,[{group:null,groups,reason:"确认"}]);
  }finally{await browser.close();await web.stop();}
});

test("changing visibility keeps corrections, uses the new version and requires checking concurrent edits",async()=>{
  let version=1,title="原题",conflict=false;
  const commands:unknown[]=[];
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==="/api/admin/content/art"&&conflict&&version===4){version++;res.statusCode=503;return {};}
    if(url.pathname==="/api/admin/content/art")return {article:{id:"art",title:"原题",source_id:"demo",body_issues:[],body_status:"ok",processing_state:"new"},
      publication:{title,summary:"摘要",tags:[],visibility:version===1?"public":"summary-only"},override:{version}};
    if(url.pathname.endsWith("/visibility")){version++;return {ok:true};}
    if(url.pathname.endsWith("/override")){
      const command=await jsonBody(req);commands.push(command);version++;
      if(conflict){title="他人修改";res.statusCode=409;return {detail:"版本冲突"};}
      title=command.fields.title;return {ok:true};
    }
    return owner(url);
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();await visit(page,web.origin+"/admin/content/art");
    const field=page.getByLabel("标题",{exact:true}),reason=page.getByLabel("状态修改原因"),save=page.getByRole("button",{name:"保存修正"});
    await field.fill("校正标题");await page.getByLabel("修正原因").fill("核实原题");
    await reason.fill("范围调整");await page.getByRole("button",{name:"仅摘要"}).click();
    const confirmation=page.getByRole("dialog");
    await expect(confirmation).toContainText("原题");
    await expect(confirmation).toContainText("公开 → 仅摘要");
    assert.equal(version,1);
    await confirmation.getByRole("button",{name:"确认更改"}).click();
    await expect(page.getByText(/当前：仅摘要/)).toBeVisible();
    await expect(field).toHaveValue("校正标题");await expect(reason).toHaveValue("");
    await save.click();await expect(save).toBeDisabled();await expect(page.getByLabel("修正原因")).toHaveValue("");
    assert.deepEqual(commands,[{version:2,reason:"核实原题",fields:{title:"校正标题"}}]);
    conflict=true;await field.fill("第二稿");await page.getByLabel("修正原因").fill("再核实");await save.click();
    await page.getByRole("button",{name:"重新载入核对"}).click();
    await expect(page.getByText(/核对失败/)).toBeVisible();
    await expect(field).toHaveValue("第二稿");
    await page.getByRole("button",{name:"重新载入核对"}).click();
    await expect(page.getByText(/标题（已保存）/)).toContainText("他人修改");
    await expect(field).toHaveValue("第二稿");await expect(save).toBeDisabled();
    await page.getByRole("button",{name:"已核对，保留我的输入"}).click();await expect(save).toBeEnabled();
  }finally{await browser.close();await web.stop();}
});

for(const engine of [chromium,webkit])test(`source save keeps its reason across a failed conflict check (${engine.name()})`,async()=>{
  const source={id:"demo",kind:"rss",tags:[],name:"示例",health:"ok",config:{feedUrl:"https://example.org/a"},interval_minutes:15,tier:"T2",participation_mode:"editorial",enabled:true,updated_at:stamp};
  let failRead=false;
  const writes: unknown[] = [];
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname!=="/api/admin/sources/demo")return owner(url);
    if(req.method==="PATCH"){writes.push(await jsonBody(req));failRead=true;source.updated_at=nextStamp;res.statusCode=409;return {detail:"已变化"};}
    if(failRead){failRead=false;res.statusCode=503;return {};}
    return {source,items:[],runs:[],stats:{total:0,last7d:0},history:[]};
  }));
  const browser=await engine.launch();
  let release=()=>{};
  const scripts=new Promise<void>(resolve=>release=resolve);
  try{
    const page=await browser.newPage();
    await page.route("**/*.js",async route=>{await scripts;await route.continue();});
    await page.goto(web.origin+"/admin/sources/demo",{waitUntil:"commit"});
    const name=page.getByLabel("名称",{exact:true}),save=page.getByRole("button",{name:"保存",exact:true});
    const dialog=page.getByRole("dialog"),reason=dialog.getByRole("textbox");
    await name.fill("草稿名");
    await page.getByLabel("采集间隔（分钟）").fill("21");
    await page.getByLabel("等级",{exact:false}).selectOption("T1");
    release();
    await expect(save).toBeEnabled();
    await save.click();await reason.fill("核实名称");
    await dialog.getByRole("button",{name:"确认",exact:true}).click();
    const compare=page.getByRole("button",{name:"重新载入核对"});
    await expect(dialog.getByRole("button",{name:"确认",exact:true})).toBeEnabled();
    await page.keyboard.press("Escape");await compare.click();
    assert.deepEqual(writes,[{patch:{name:"草稿名",interval_minutes:21,tier:"T1"},version:stamp,reason:"核实名称"}]);
    await expect(page.getByText(/核对失败/)).toBeVisible();await compare.click();
    await expect(compare).toHaveCount(0);await expect(name).toHaveValue("草稿名");
    await save.click();await expect(reason).toHaveValue("核实名称");await page.keyboard.press("Escape");
    await page.getByRole("button",{name:"暂停",exact:true}).click();await expect(reason).toHaveValue("");
    await page.keyboard.press("Escape");await name.fill("示例");await name.fill("另一项修改");
    await save.click();await expect(reason).toHaveValue("");
  }finally{release();await browser.close();await web.stop();}
});

for (const engine of [chromium, webkit]) for (const edit of ["config", "mixed", "invalid"]) {
  test(`source JSON edited before hydration survives and submits only edited fields (${edit}, ${engine.name()})`, async () => {
    const source = { id:"demo", kind:"rss", tags:[], name:"示例", health:"ok", config:{feedUrl:"https://example.org/a"},
      interval_minutes:15, tier:"T2", participation_mode:"editorial", site_fulltext:false, enabled:true, updated_at:stamp };
    const writes: unknown[] = [];
    const web = await startWebServer(fakeApi(async (url,res,req) => {
      if (url.pathname !== "/api/admin/sources/demo") return owner(url);
      if (req.method === "PATCH") {
        writes.push(await jsonBody(req));
        res.statusCode = 409;
        return {detail:"已变化"};
      }
      return {source, items:[], runs:[], stats:{total:0,last7d:0}, history:[]};
    }));
    const browser = await engine.launch();
    let release = () => {};
    const scripts = new Promise<void>(resolve => release = resolve);
    try {
      const page = await browser.newPage({viewport:{width:1366,height:860}});
      await page.route("**/*.js", async route => { await scripts; await route.continue(); });
      await page.goto(web.origin+"/admin/sources/demo", {waitUntil:"commit"});
      const config = page.getByLabel("采集配置（JSON）"), save = page.getByRole("button",{name:"保存",exact:true});
      const value = {feedUrl:"https://example.org/new"};
      const draft = edit === "invalid" ? '{\n"feedUrl":,}' : JSON.stringify(value);
      await page.getByText("高级配置（JSON）",{exact:true}).click();
      await config.fill(draft);
      if (edit === "mixed") {
        await page.getByLabel("标签（逗号分隔）").fill("news, source");
        await page.getByLabel("站内可展示全文").check();
      }
      await expect(config).toHaveValue(draft);
      release();
      await expect(save).toBeEnabled();
      await expect(config).toHaveValue(draft);
      await save.click();
      if (edit === "invalid") {
        await expect(page.getByText(/配置不是合法 JSON/)).toContainText("第 2 行");
        await expect(config).toHaveValue(draft);
        assert.deepEqual(writes, []);
        await config.fill(JSON.stringify(value));
        await save.click();
      }
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox").fill("更新地址");
      await dialog.getByRole("button",{name:"确认",exact:true}).click();
      const patch = edit === "mixed" ? {config:value, tags:["news","source"], site_fulltext:true} : {config:value};
      await expect.poll(() => writes).toEqual([{patch, version:stamp, reason:"更新地址"}]);
    } finally { release(); await browser.close(); await web.stop(); }
  });
}

test("source preview follows the submitted settings and pausing never writes or clears the draft",async()=>{
  let release!:()=>void;
  const held=new Promise<void>(resolve=>release=resolve),writes:unknown[]=[];
  const source={id:"demo",kind:"rss",tags:[],name:"示例",health:"ok",config:{feedUrl:"https://example.org/a"},interval_minutes:15,tier:"T2",participation_mode:"editorial",enabled:true,updated_at:stamp};
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==="/api/admin/sources/preview"){await held;return {count:1,ms:5,items:[{title:"配置甲",url:"https://example.org/article"}]};}
    if(url.pathname==="/api/admin/sources/demo"){
      if(req.method==="PATCH"){writes.push(await jsonBody(req));source.enabled=false;source.updated_at=nextStamp;return {ok:true};}
      return {source,items:[],runs:[],stats:{total:0,last7d:0},history:[]};
    }
    return owner(url);
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();await visit(page,web.origin+"/admin/sources/demo");
    const name=page.getByLabel("名称",{exact:true}),config=page.getByLabel("采集配置（JSON）"),interval=page.getByLabel("采集间隔（分钟）");
    const pause=page.getByRole("button",{name:"暂停",exact:true}),preview=page.getByRole("button",{name:"预览当前配置"});
    await preview.click();await expect(pause).toBeDisabled();
    const draft='{"feedUrl":"https://example.org/b"}';
    await page.getByText("高级配置（JSON）",{exact:true}).click();
    await config.fill(draft);release();await expect(page.getByText("配置已变化，请重新预览。")).toBeVisible();
    await expect(page.getByText("配置甲")).toHaveCount(0);
    await name.fill("草稿名");await interval.fill("21");await pause.click();
    const dialog=page.getByRole("dialog");await dialog.getByRole("textbox").fill("排查采集");await dialog.getByRole("button",{name:"暂停"}).click();
    await expect(page.getByRole("button",{name:"恢复",exact:true})).toBeEnabled();
    await expect(name).toHaveValue("草稿名");await expect(config).toHaveValue(draft);await expect(interval).toHaveValue("21");
    assert.deepEqual(writes,[{patch:{enabled:false},reason:"排查采集",version:stamp}]);
    await config.fill('{\n"地址":,}');await preview.click();await expect(page.getByText(/配置不是合法 JSON/)).toContainText("第 2 行");
  }finally{release();await browser.close();await web.stop();}
});

test("feedback saves status with the note and retains the draft when a conflict removes the row",async()=>{
  const writes:unknown[]=[];
  const row={id:22,created_at:stamp,updated_at:stamp,status:"new",note:"",content:"网址 https://example.org/?q="+"a".repeat(200),email:"a".repeat(170)+"@test.invalid"};
  const web=await startWebServer(fakeApi(async(url,res,req)=>{
    if(url.pathname==="/api/admin/feedback"){
      const filter=url.searchParams.get("status");
      return {page:1,rows:filter&&filter!==row.status?[]:[row],counts:{[row.status]:1},bans:[]};
    }
    if(url.pathname==="/api/admin/feedback/22"){
      const command=await jsonBody(req);writes.push(command);
      if(writes.length===1){row.status="resolved";row.updated_at=nextStamp;res.statusCode=409;return {detail:"已更新"};}
      row.status=command.status;row.note=command.note;return {ok:true};
    }
    return owner(url);
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1024,height:768}});await visit(page,web.origin+"/admin/feedback?status=new");
    const note=page.getByLabel("处理备注"),status=page.getByLabel("处理状态"),save=page.getByRole("button",{name:"保存处理结果"});
    await expect(save).toBeVisible();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),1024);
    await note.fill("待复查");await status.selectOption("triaged");assert.equal(writes.length,0);
    await save.click();await page.getByRole("button",{name:"重新载入核对"}).click();
    await expect(page.getByText(/已移出本页/)).toBeVisible();await expect(page.getByText(/待复查/)).toBeVisible();
    await page.getByRole("link",{name:"查看全部反馈"}).click();
    await expect(note).toHaveValue("待复查");await expect(status).toHaveValue("triaged");await expect(save).toBeDisabled();
    await expect(page.getByText(/处理状态（已保存）/)).toContainText("已解决");
    await page.getByRole("button",{name:"已核对，保留我的输入"}).click();await save.click();
    await expect(page.getByText("处理结果未保存")).toHaveCount(0);
    assert.deepEqual(writes,[stamp,nextStamp].map(version=>({status:"triaged",note:"待复查",version})));
  }finally{await browser.close();await web.stop();}
});

for(const engine of [chromium,webkit])test(`admin audit submits both filters and restores search fields on history navigation (${engine.name()})`,async()=>{
  let release!:()=>void;
  const held=new Promise<void>(resolve=>release=resolve);
  const web=await startWebServer(fakeApi(async url=>{
    if(url.pathname==="/api/admin/audit"){
      if(url.searchParams.get("action")==="auth.")await held;
      return {rows:[],page:1};
    }
    if(url.pathname==="/api/admin/content")return {rows:[]};
    if(url.pathname==="/api/admin/sources")return {rows:[],page:1,totals:{total:0,enabled:0,failing:0,degraded:0}};
    if(url.pathname==="/api/admin/feedback")return {rows:[],page:1,bans:[],counts:{}};
    return owner(url);
  }));
  const browser=await engine.launch();
  try{
    const page=await browser.newPage();await visit(page,web.origin+"/admin/audit?page=2");
    const action=page.getByLabel("按操作筛选"),subject=page.getByLabel("按对象筛选");
    await action.fill("auth.");await action.press("Enter");
    await expect(subject).toBeDisabled();await expect(action).toBeDisabled();
    release();await expect(page).toHaveURL(/audit\?action=auth\.&subject=$/);
    await expect(page.getByText(/当前筛选/)).toContainText("auth.");
    await subject.fill("source:id");await page.getByRole("button",{name:"筛选",exact:true}).click();
    await expect(page.getByText(/当前筛选/)).toContainText("source:id");
    await page.goBack();await expect(subject).toHaveValue("");await page.goForward();await expect(subject).toHaveValue("source:id");
    await page.getByRole("link",{name:"清空",exact:true}).click();await expect(action).toHaveValue("");await expect(subject).toHaveValue("");
    for(const [route,label] of [["content","搜索内容"],["sources","搜索信源"],["feedback","搜索反馈"]] as const){
      await visit(page,web.origin+"/admin/"+route+"?q=A");
      const search=page.getByLabel(label,{exact:true});await search.fill("B");await search.press("Enter");
      await expect(page).toHaveURL(/q=B/);await page.goBack();await expect(search).toHaveValue("A");
      await page.goForward();await expect(search).toHaveValue("B");
    }
  }finally{release();await browser.close();await web.stop();}
});

test('source drafts are labelled, survive a type switch and discard a stale preview', async () => {
  let release!:()=>void;
  const held=new Promise<void>(resolve=>release=resolve);
  const web=await startWebServer(fakeApi(async url=>{
    if(url.pathname==='/api/admin/me')return {name:'Fixture admin',csrf:'test-csrf',dev:false};
    if(url.pathname==='/api/admin/nav-counts')return {};
    if(url.pathname==='/api/admin/sources/preview'){
      await held;return {count:1,ms:1,items:[{title:'原配置预览',url:'https://example.org/article'}]};
    }
  }));
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await visit(page,web.origin+'/admin/sources/new');
    const config=page.getByRole('textbox',{name:'采集配置（JSON）'}),kind=page.getByRole('combobox',{name:'采集方式'});
    await page.getByText('高级配置（JSON）',{exact:true}).click();
    await page.getByText('采集配置（JSON）',{exact:true}).click();await expect(config).toBeFocused();
    const rss='{"feedUrl":"https://example.org/saved.xml"}';
    await config.fill(rss);await kind.selectOption('web_list');await kind.selectOption('rss');await page.getByText('高级配置（JSON）',{exact:true}).click();await expect(config).toHaveValue(rss);
    await page.getByRole('button',{name:'预览抓取'}).click();await config.fill('{"feedUrl":"https://example.org/changed.xml"}');
    release();await expect(page.getByText('配置已变化，请重新预览。')).toBeVisible();
    await expect(page.getByRole('link',{name:'原配置预览'})).toHaveCount(0);
  }finally{release();await browser.close();await web.stop();}
});

for (const engine of [chromium, webkit]) test(`reason dialog contains focus and preserves the budget submission contract (${engine.name()})`, async () => {
  const browser = await engine.launch();
  let web: WebServer | undefined, release: (() => void) | undefined;
  let fail = true;
  const commands: unknown[] = [];
  const settings: AdminSettings = {
    contact: { wechatQr: null, feishuQr: null },
    budgets: [{ service: "llm", per_minute: 10, per_hour: 100, per_day: 1000, note: null, updated_at: "2026-10-04T08:00:00.000Z" as Timestamp, used_day: 0, used_hour: 0 }],
  };
  try {
    web = await startWebServer(fakeApi(async (url, res, req) => {
      if (url.pathname === "/api/admin/me") return { name: "Fixture admin", csrf: "test-csrf", dev: false };
      if (url.pathname === "/api/admin/nav-counts") return {};
      if (url.pathname === "/api/admin/settings") return settings;
      if (url.pathname === "/api/admin/budgets/llm" && req.method === "PUT") {
        assert.equal(req.headers["x-csrf-token"], "test-csrf");
        assert(req.headers["idempotency-key"]);
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        commands.push(JSON.parse(Buffer.concat(chunks).toString()));
        await new Promise<void>(resolve => { release = resolve; });
        if (fail) { res.statusCode = 409; return { detail: "预算已变化，请核对后重试" }; }
        return { ok: true };
      }
    }));
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    // Record before navigation so failed dismissals can be diagnosed without pausing the interactions.
    await page.addInitScript(() => {
      const events: Array<Record<string, unknown>> = [];
      (globalThis as typeof globalThis & { __reasonDialogEvents?: typeof events }).__reasonDialogEvents = events;
      const describe = (target: EventTarget | null) => target instanceof Element
        ? { tag: target.tagName, role: target.getAttribute("role"), label: target.getAttribute("aria-label"), state: target.getAttribute("data-state"), classes: target.getAttribute("class") }
        : null;
      const record = (event: Record<string, unknown>) => {
        events.push({ at: performance.now(), ...event });
        if (events.length > 100) events.shift();
      };
      for (const type of ["keydown", "pointerdown", "click", "dismissableLayer.pointerDownOutside", "animationstart", "animationend", "animationcancel"]) {
        const capture = (event: Event) => {
          if (event instanceof KeyboardEvent && !["Escape", "Tab"].includes(event.key)) return;
          if (event instanceof AnimationEvent && !(event.target instanceof Element && event.target.matches('[role="dialog"], .reason-dialog-overlay'))) return;
          record({ type, phase: event.eventPhase, target: describe(event.target), prevented: event.defaultPrevented,
            ...(event instanceof KeyboardEvent ? { key: event.key } : {}),
            ...(event instanceof MouseEvent ? { x: event.clientX, y: event.clientY } : {}),
            ...(event instanceof AnimationEvent ? { animation: event.animationName } : {}),
          });
        };
        document.addEventListener(type, capture, true);
        window.addEventListener(type, capture);
      }
      new MutationObserver(mutations => {
        for (const mutation of mutations) {
          if (mutation.target instanceof Element && mutation.target.matches('[role="dialog"], .reason-dialog-overlay')) {
            record({ type: "state", target: describe(mutation.target), previous: mutation.oldValue });
          }
        }
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-state"], attributeOldValue: true });
    });
    await visit(page, web.origin + "/admin/settings");
    const minute = page.getByRole("spinbutton", { name: "llm 每分钟" });
    const opener = page.getByRole("button", { name: "保存", exact: true });
    await minute.fill("");
    await expect(minute).toHaveValue("");
    await expect(minute).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText(/请输入 0 到 2147483647 的整数/)).toBeVisible();
    await expect(opener).toBeDisabled();
    assert.equal(commands.length, 0);
    for (const invalid of ["-1", "1.5", "2147483648"]) {
      await minute.fill(invalid);
      await expect(minute).toHaveAttribute("aria-invalid", "true");
      await expect(opener).toBeDisabled();
    }
    await minute.fill("0");
    await expect(opener).toBeEnabled();
    await opener.click();
    await expect(page.getByRole("dialog")).toHaveAccessibleDescription(/每分钟：10 → 0/);
    await expect(page.getByRole("dialog")).toHaveAccessibleDescription(/将立即停用.*服务/);
    await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
    assert.equal(commands.length, 0);
    await minute.fill("20");
    await opener.click();
    const dialog = page.getByRole("dialog");
    const reason = dialog.getByRole("textbox");
    const save = dialog.getByRole("button", { name: "保存", exact: true });
    const cancel = dialog.getByRole("button", { name: "取消", exact: true });
    await expect(reason).toBeFocused();
    await reason.fill("   ");
    await expect(save).toBeDisabled();
    assert.equal(commands.length, 0);
    await reason.fill("  核实后调整预算  ");
    await save.focus();
    await page.keyboard.press("Tab");
    await expect(reason).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(save).toBeFocused();
    await expect(dialog).toHaveAccessibleName("调整 llm 的请求上限");
    await expect(dialog).toHaveAccessibleDescription(/超过后请求暂停/);
    await expect(dialog).toHaveAccessibleDescription(/每分钟：10 → 20/);
    await save.click();
    await expect.poll(() => commands.length).toBe(1);
    await expect(save).toBeDisabled();
    await page.mouse.click(1400, 40);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(cancel).toBeDisabled();
    assert.deepEqual(commands[0], { perMinute: 20, perHour: 100, perDay: 1000, version: settings.budgets[0]!.updated_at, reason: "核实后调整预算" });
    release!();
    await expect(save).toBeEnabled();
    await expect(dialog).toBeVisible();
    await expect(reason).toHaveValue("  核实后调整预算  ");
    await page.keyboard.press("Escape");
    await page.getByRole("button", {name:"重新载入核对"}).click();
    await expect(opener).toBeEnabled();
    await opener.click();
    await expect(reason).toHaveValue("  核实后调整预算  ");
    fail = false;
    await save.click();
    await expect.poll(() => commands.length).toBe(2);
    release!();
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    assert.deepEqual(commands[1], commands[0]);

    // A click can arrive as soon as the textarea is focused, before the next task.
    await page.evaluate(() => {
      const onFocus = (event: FocusEvent) => {
        if (!(event.target instanceof HTMLTextAreaElement)) return;
        document.removeEventListener("focusin", onFocus);
        queueMicrotask(() => {
          const backdrop = document.elementFromPoint(1400, 40)!;
          for (const type of ["pointerdown", "pointerup", "click"]) {
            backdrop.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerType: "mouse", clientX: 1400, clientY: 40 }));
          }
        });
      };
      document.addEventListener("focusin", onFocus);
    });
    await opener.click();
    await expect(dialog, "the first backdrop click closes the dialog").toHaveCount(0);
    await expect(opener).toBeFocused();

    for (const dismiss of ["escape", "cancel", "outside"] as const) {
      await opener.click();
      await expect(reason).toHaveValue("");
      await expect(reason).toBeFocused();
      await reason.fill("取消的草稿");
      if (dismiss === "escape") await page.keyboard.press("Escape");
      else if (dismiss === "cancel") await cancel.click();
      else {
        await page.mouse.click(1400, 40, { button: "right" });
        await expect(reason).toHaveValue("取消的草稿");
        const box = (await reason.boundingBox())!;
        await page.mouse.move(box.x + 12, box.y + 12);
        await page.mouse.down();
        await page.mouse.move(1400, 40);
        await page.mouse.up();
        await expect(reason).toHaveValue("取消的草稿");
        await page.mouse.click(1400, 40);
      }
      try {
        await expect(dialog, `${engine.name()}: close via ${dismiss}`).toHaveCount(0);
      } catch (error) {
        const evidence = await page.evaluate(() => ({
          events: (globalThis as typeof globalThis & { __reasonDialogEvents?: unknown[] }).__reasonDialogEvents,
          targetAtOutsideClick: document.elementFromPoint(1400, 40)?.getAttribute("class"),
          nodes: [...document.querySelectorAll('[role="dialog"]')].flatMap(dialog => [dialog.parentElement, dialog]).filter((node): node is HTMLElement => node instanceof HTMLElement).map(node => ({
            role: node.getAttribute("role"), state: node.getAttribute("data-state"), rect: node.getBoundingClientRect().toJSON(),
            opacity: getComputedStyle(node).opacity, animation: getComputedStyle(node).animationName,
            animations: node.getAnimations().map(animation => ({ state: animation.playState, time: String(animation.currentTime) })),
          })),
        })).catch(evidenceError => ({ error: String(evidenceError) }));
        console.error("Reason dialog dismissal evidence", JSON.stringify({ engine: engine.name(), dismiss, evidence }));
        throw error;
      }
      await expect(opener).toBeFocused();
    }
    assert.equal(commands.length, 2, "dismissal never submits a command");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await opener.click();
    await expect(reason).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    assert.equal(web.logs(), "");
  } finally {
    release?.();
    await browser.close();
    await web?.stop();
  }
});
