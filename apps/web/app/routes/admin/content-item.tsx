import { StatusBar } from "../../components/ui/StatusBar";
import {useState} from "react";
import {Link} from "react-router";
import type {Route} from "./+types/content-item";
import type {AdminContentChain,AdminJobResult} from "@agidawn/contracts/admin";
import {adminRead} from "../../lib/admin.server";
import {fieldProblem,jobMessage,useAdminAction} from "../../features/admin/action";
import {AdminRecord, useDraftGuard, useAdminDraft,useAdminRecord} from "../../features/admin/draft";
import {BODY_LABEL,PROCESSING_LABEL,VISIBILITY_LABEL} from "../../features/admin/labels";
import {SITE} from "@agidawn/site";
import {AdminPage,Button,Card,Input,Json,ReasonDialog,Time} from "../../features/admin/ui";
export const loader=({request,params}:Route.LoaderArgs)=>adminRead<AdminContentChain>(request,"/api/admin/content/"+params.id);
export const headers=()=>({"Cache-Control":"no-store"});
export const shouldRevalidate=()=>true;
export const meta=()=>[{title:`内容详情 · ${SITE.name} 后台`}];
export default function ContentItem({loaderData,params}:Route.ComponentProps){
  return <AdminRecord key={params.id} value={loaderData}>{chain=><ContentRecord chain={chain}/>}</AdminRecord>;
}
function ContentRecord({chain}:{chain:AdminContentChain}){
  const {record,reload}=useAdminRecord(chain, "/api/admin/content/"+encodeURIComponent(chain.article.id));
  return <ContentEditor key={chain.article.id} chain={record} reload={reload} />;
}
function ContentEditor({chain,reload}:{chain:AdminContentChain;reload:()=>Promise<void>}){
  const [task,setTask]=useState("");
  const {run,busy,pending,failure}=useAdminAction(),[reason,setReason]=useState(""),article=chain.article,publication=chain.publication,version=chain.override?.version??0;
  const saved={title:publication?.title??article.title,summary:publication?.summary??"",tags:publication?.tags.join(", ")??""};
  const correction=useAdminDraft(reload,saved,{title:"标题",summary:"来源摘要",tags:"主题标签"});
  const {draft,update,dirty}=correction;
  const fieldFailure=correction.unconfirmed&&failure?.label==="override"?failure:null;
  const [editReason,setEditReason]=useState("");
  useDraftGuard(dirty || !!reason || !!editReason);
  const [target,setTarget] = useState<string|null>(null);
  const current = publication ? VISIBILITY_LABEL[publication.visibility] ?? publication.visibility : "尚未发布";
  const decision = chain.override?.visibility;
  const restricted = publication?.eligible === false;
  const impact = target==="withdrawn"?"文章将从公开列表、搜索和文章页撤下。重新采集不会恢复公开。":
    target==="summary-only"?"公开页只提供摘要和原文链接，不展示正文、译文及其图片。":
    "符合发布条件后可公开阅读。正文、译文和图片仍受当前来源许可限制。";
  async function save(){
    if(!dirty||busy||correction.conflict||!editReason.trim())return;
    const fields={
      ...(draft.title!==saved.title&&{title:draft.title}),
      ...(draft.summary!==saved.summary&&{summary:draft.summary}),
      ...(draft.tags!==saved.tags&&{tags:draft.tags.split(/[,，]/).map(value=>value.trim()).filter(Boolean)}),
    };
    const result=await run("POST","/api/admin/content/"+article.id+"/override",{version,reason:editReason,fields},{label:"override",success:"修正已保存"});
    if(result!==null){correction.reset();setEditReason("");}else correction.failed();
  }
  return <AdminPage title={saved.title} subtitle={article.id}>
    <div className="mb-5 flex flex-wrap gap-5 text-sm text-accent"><Link to={"/admin/sources/"+article.source_id}>来源：{article.source_name}</Link><Link to={"/items/"+article.id}>公开页面</Link><a href={article.url} target="_blank" rel="noreferrer">原文</a><Link to={"/admin/reader/articles/"+article.id}>私人阅读、笔记与分类</Link></div>
    <div className="grid gap-5 xl:grid-cols-2"><Card title="公开状态">
      <p className="mb-4 text-sm text-ink-3">当前：{current} · 人工决定：{decision ? VISIBILITY_LABEL[decision] : "未设置"} · {article.site_fulltext?"来源允许全文":"来源只展示摘要和链接"}</p>
      {restricted&&<p className="mb-3 text-sm text-amber-ink">目前不符合公开条件。恢复资格后将按人工决定展示。</p>}
      <label className="block text-sm">状态修改原因<Input className="mt-2" required disabled={busy} {...fieldProblem(correction.unconfirmed&&failure?.label==="visibility"?failure:null,"reason")} value={reason} onChange={event=>setReason(event.target.value)} placeholder="说明更正或下架原因"/></label>
      <div className="mt-4 flex flex-wrap gap-3">{Object.entries(VISIBILITY_LABEL).map(([visibility,label])=><Button key={visibility}
        disabled={busy||!reason.trim()||decision===visibility} tone={visibility==="withdrawn"?"danger":"secondary"}
        onClick={e=>{e.currentTarget.focus();setTarget(visibility);}}>{visibility==="withdrawn"?"下架":visibility==="public"?"恢复公开":label}</Button>)}</div>
      {target===null&&failure?.label==="visibility"&&correction.notice(failure.message)}
      <ReasonDialog open={target!==null} error={correction.unconfirmed&&failure?.label==="visibility"?failure.message+" 请取消后核对已保存的内容。":undefined} title={`更改「${saved.title}」的公开状态`} requireReason={false} showReason={false}
        description={<>{article.id} · {restricted?"人工决定："+(decision?VISIBILITY_LABEL[decision]:"未设置"):current} → {VISIBILITY_LABEL[target??""]}<p>{impact}</p>{restricted&&<p>当前仍不可见，恢复资格后按此决定展示。</p>}<p>原因　{reason}</p></>}
        danger={target==="withdrawn"} confirmLabel={target==="withdrawn"?"确认下架":"确认更改"} busy={busy} onClose={()=>setTarget(null)}
        onSubmit={async()=>{
          const result=await run("POST","/api/admin/content/"+article.id+"/visibility",{visibility:target,version,reason},{label:"visibility",success:"公开状态已更新"});
          if(result!==null)setReason("");else correction.failed();
          return result!==null;
        }}/>
      <p className="mt-4 text-sm text-ink-3">下架决定会保留；重新采集或重新提取正文不会自动恢复。</p>
    </Card><Card title="正文处理"><p className="text-sm">状态：{BODY_LABEL[article.body_status]??article.body_status} · 修订 {article.body_revision??"无"} · {PROCESSING_LABEL[article.processing_state]??article.processing_state}</p>
      {article.processing_error&&<p className="my-3 break-words text-sm text-hot">{article.processing_error}</p>}
      {article.body_issues.map((issue,i)=><p className="my-2 text-sm" key={i}>{issue.message}</p>)}
      <p className="my-4 text-sm text-ink-3">重新提取失败时保留最后可用正文。已配置的付费提取服务受后台预算限制。</p>
      <Button disabled={busy} busy={pending==="extract"} onClick={async()=>{
        setTask("");
        const result=await run<AdminJobResult>("POST","/api/admin/content/"+article.id+"/rerun",{step:"extract"},{label:"extract"});
        if(result!==null)setTask(jobMessage(result,"正文任务"));
      }}>重新提取正文</Button>
      {(task||failure?.label==="extract")&&<StatusBar error={failure?.label==="extract"}>
        {failure?.label==="extract"?failure.message:task} <Link className="underline" to="/admin/runs">查看运行情况</Link> · <a className="underline" href="#diagnostics">查看本篇诊断</a>
      </StatusBar>}
    </Card></div>
    <Card className="mt-5" title="人工修正"><form onSubmit={event=>{event.preventDefault();void save();}}>
      <fieldset className="min-w-0 space-y-4" disabled={busy}>
      <label className="block text-sm">标题<Input className="mt-2" name="title" {...fieldProblem(fieldFailure,"title")} maxLength={300} required value={draft.title} onChange={e=>update({...draft,title:e.target.value})}/></label>
      <label className="block text-sm">来源摘要<textarea className="mt-2 min-h-24 w-full rounded-control border border-line aria-invalid:border-hot bg-surface p-3" name="summary" {...fieldProblem(fieldFailure,"summary")} maxLength={2000} value={draft.summary} onChange={e=>update({...draft,summary:e.target.value})}/></label>
      <label className="block text-sm">主题标签（逗号分隔）<Input className="mt-2" name="tags" {...fieldProblem(fieldFailure,"tags")} value={draft.tags} onChange={e=>update({...draft,tags:e.target.value})}/></label>
      <label className="block text-sm">修正原因<Input className="mt-2" name="reason" {...fieldProblem(fieldFailure,"reason")} required value={editReason} onChange={e=>setEditReason(e.target.value)}/></label>
      {failure?.label!=="visibility"&&correction.notice(fieldFailure?.message)}
      <Button type="submit" disabled={!dirty||correction.conflict||!editReason.trim()}>保存修正</Button>
      </fieldset>
    </form></Card>
    <Card className="mt-5" title={<span id="diagnostics">材料与操作记录</span>}><p className="mb-4 text-sm">首次收录：<Time at={article.discovered_at}/> · 原文时间：<Time at={article.published_at}/></p><Json value={{discoveries:chain.discoveries,revisions:chain.revisions,override:chain.override,history:chain.history}} label="查看诊断记录"/></Card>
  </AdminPage>;
}
