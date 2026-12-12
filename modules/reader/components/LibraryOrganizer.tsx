import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {Link,useOutletContext,useRevalidator} from "react-router";
import * as Dialog from "@radix-ui/react-dialog";
import {OwnerRequestError,ownerRequest} from "../client.ts";
import type {BulkClassificationPatch,BulkClassificationResult,BulkReaderStatePatch,BulkReaderStateResult,ReaderLibrary,ReaderState} from "../contracts.ts";
import {withLibrarySearch} from "../library-navigation.ts";
import {fullDateTime} from "../../../apps/web/app/lib/format.ts";
import NoteBatchExport from './NoteBatchExport.tsx';
import LibraryNote from './LibraryNote.tsx';
import LibraryPassages from './LibraryPassages.tsx';

const control="mt-1 block min-h-12 w-full min-w-0 rounded-control border border-line bg-surface px-3 text-base focus-visible:outline-2 focus-visible:outline-accent";
const button="min-h-12 rounded-control border border-line px-4 disabled:opacity-50";
const matchLabels={title:"标题",summary:"摘要",body:"正文",note:"整篇笔记",excerpt:"划线摘录",annotation:"选区笔记"};
const statusLabels={'to-read':"待读",reading:"在读",read:"已读"};

export default function LibraryOrganizer({items,filters,navigating,returnSearch,hasCursor}:{
  items:ReaderLibrary["items"];
  filters:ReaderLibrary["filters"];
  navigating:boolean;
  returnSearch:string;
  hasCursor:boolean;
}){
  const [selected,setSelected]=useState<string[]>([]),[category,setCategory]=useState("");
  const [actions,setActions]=useState<Record<string,"add"|"remove"|"">>({}),[review,setReview]=useState(false),[editing,setEditing]=useState(false);
  const [kind,setKind]=useState<"classification"|"state">("classification"),[starred,setStarred]=useState(""),[status,setStatus]=useState<ReaderState["status"]|"">("");
  const [saving,setSaving]=useState(false),[exporting,setExporting]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState("");
  const savingRef=useRef(false),selectAll=useRef<HTMLInputElement>(null),trigger=useRef<HTMLButtonElement>(null);
  const results=useRef<HTMLDivElement>(null),feedback=useRef<HTMLParagraphElement>(null);
  const dialog=useRef<HTMLDivElement>(null),heading=useRef<HTMLHeadingElement>(null),check=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{
    if(!editing)return;
    if(review){
      if(dialog.current)dialog.current.scrollTop=0;
      heading.current?.focus({preventScroll:true});
    }else check.current?.focus();
  },[review]);
  const {expireSession}=useOutletContext<{expireSession:()=>void}>(),revalidator=useRevalidator();
  const busy=saving||navigating||revalidator.state!=="idle",chosen=items.filter(item=>selected.includes(item.id));
  const additions=filters.topics.filter(topic=>actions[topic.slug]==="add"),removals=filters.topics.filter(topic=>actions[topic.slug]==="remove");
  const categoryNames=new Map(filters.categories.map(item=>[item.id,item.name]));
  const topicNames=new Map(filters.topics.map(item=>[item.slug,item.name]));
  const reset=()=>{setSelected([]);setCategory("");setActions({});setKind("classification");setStarred("");setStatus("");setReview(false);setEditing(false);setError("");};
  // A refreshed result page must never retain hidden selections or old versions.
  useEffect(()=>{reset();},[items]);
  useEffect(()=>{if(selectAll.current)selectAll.current.indeterminate=chosen.length>0&&chosen.length<items.length;},[chosen.length,items.length]);
  const select=(ids:string[])=>{setSelected(ids);setReview(false);setError("");setMessage("");};
  const submit=async()=>{
    if(savingRef.current||busy||exporting)return;
    if(!chosen.length){setError("请先选择文章");return;}
    if(kind==="state"?!starred&&!status:!category&&!additions.length&&!removals.length){setError(kind==="state"?"请选择收藏或阅读状态操作":"请选择分类，或指定要添加、移除的主题");return;}
    if(!review){setError("");setReview(true);return;}
    const payload:BulkClassificationPatch|BulkReaderStatePatch=kind==="state"
      ?{articles:chosen.map(item=>({id:item.id,expectedVersion:item.state.version})),...(starred?{starred:starred==="true"}:{}),...(status?{status}:{})}
      :{articles:chosen.map(item=>({id:item.id,expectedVersion:item.classificationVersion})),...(category?{category:category==="uncategorized"?null:category}:{}),addTopicSlugs:additions.map(t=>t.slug),removeTopicSlugs:removals.map(t=>t.slug)};
    savingRef.current=true;setSaving(true);setMessage("");setError("");
    try{
      const result=await ownerRequest<BulkClassificationResult|BulkReaderStateResult>("/api/admin/reader/"+kind,"PATCH",payload);
      reset();setMessage(`已整理${result.selected}篇，其中${result.changed}篇有变更。列表已按原条件刷新。`);
      await revalidator.revalidate();
    }catch(error){
      if(error instanceof OwnerRequestError&&error.status===401)expireSession();
      else if(error instanceof OwnerRequestError)setError(error.status===409?"保存冲突，整批未保存。当前选择和操作已保留，请重新载入列表后再整理。":`整批未保存：${error.message}`);
      else setError("未能确认保存结果，请重新载入列表核对后再整理。");
    }finally{savingRef.current=false;setSaving(false);}
  };
  return <div ref={results} tabIndex={-1} aria-busy={busy}>
    <Dialog.Root open={editing} onOpenChange={open=>{if(!busy){setEditing(open);if(!open)setReview(false);}}}>
    {items.length>0&&<fieldset disabled={busy} className="min-w-0 border-y border-line bg-bg py-2 lg:sticky lg:top-0 lg:z-10"><legend className="sr-only">选择本页文章</legend>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label className="flex min-h-11 cursor-pointer items-center gap-2"><input ref={selectAll} type="checkbox" name="selectAll" checked={chosen.length===items.length} onChange={event=>select(event.target.checked?items.map(item=>item.id):[])} className="size-4 accent-accent"/>全选本页</label>
        <span aria-live="polite" className="min-w-18 text-sm text-ink-3">已选{chosen.length}篇</span>
        <button type="button" disabled={!chosen.length} className={button} onClick={()=>select([])}>取消选择</button>
        <Dialog.Trigger asChild><button ref={trigger} type="button" disabled={!chosen.length||exporting} className={button}>批量整理</button></Dialog.Trigger>
        <NoteBatchExport ids={chosen.map(item=>item.id)} result={items} blocked={busy} onBusy={setExporting}/>
      </div>
      <p className="mt-1 text-sm text-ink-3">仅操作本页所选文章，切换筛选、翻页或重载会清除选择。</p>
    </fieldset>}
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[75] grid place-items-center bg-ink/30 p-4">
        <Dialog.Content ref={dialog} className="max-h-[min(48rem,90dvh)] w-full max-w-2xl overflow-y-auto rounded-sheet bg-raised p-5 shadow-2xl ring-1 ring-line-strong"
          onCloseAutoFocus={event=>{
            event.preventDefault();
            if (trigger.current&&!trigger.current.matches(":disabled")) trigger.current.focus({preventScroll:true});
            else (feedback.current??results.current)?.focus();
          }}>
          <div className="flex items-center justify-between gap-4">
            <Dialog.Title className="text-lg font-semibold">批量整理</Dialog.Title>
            <Dialog.Close asChild><button type="button" disabled={busy} className={button}>关闭</button></Dialog.Close>
          </div>
          <Dialog.Description className="mt-1 text-sm text-ink-3">已选 {chosen.length} 篇，确认后才会保存。</Dialog.Description>
    <form method="post" action="/admin/reader" aria-label="批量整理文章" className="mt-4" onSubmit={event=>{event.preventDefault();if(!review)void submit();}}>
      <fieldset disabled={busy||exporting} className="min-w-0"><legend className="sr-only">批量整理操作</legend>
        <div hidden={review}>
          <fieldset className="mt-4 min-w-0"><legend className="font-medium">整理内容</legend><div className="mt-1 flex flex-wrap gap-x-6 gap-y-2">{([{value:"classification",label:"分类与主题"},{value:"state",label:"收藏与阅读状态"}] as const).map(option=><label key={option.value} className="flex min-h-12 cursor-pointer items-center gap-3"><input type="radio" name="bulkKind" value={option.value} checked={kind===option.value} onChange={()=>{setKind(option.value);setError("");}} className="size-4 accent-accent"/>{option.label}</label>)}</div></fieldset>
          {kind==="classification"?<>
            <label className="mt-4 block text-sm">批量分类<select name="bulkCategory" value={category} onChange={event=>{setCategory(event.target.value);setError("");}} className={control}><option value="">不改变分类</option>{filters.categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
            <fieldset className="mt-4 min-w-0"><legend className="font-medium">主题操作</legend><p className="mt-1 text-sm text-ink-3">每个主题可保留、添加或移除；其他已有标签保留。</p><div className="mt-3 grid gap-4 sm:grid-cols-2">{filters.topics.map(topic=><label key={topic.slug} className="min-w-0 text-sm">{topic.name}<select name={"topic-"+topic.slug} value={actions[topic.slug]??""} onChange={event=>{setActions({...actions,[topic.slug]:event.target.value as "add"|"remove"|""});setError("");}} className={control}><option value="">保留</option><option value="add">添加</option><option value="remove">移除</option></select></label>)}</div></fieldset>
          </>:<>
            <p className="mt-3 text-sm text-ink-3">收藏和阅读状态可分别保留或修改；私人笔记、分类、主题和正文保留。</p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="min-w-0 text-sm">批量收藏<select name="bulkStarred" value={starred} onChange={event=>{setStarred(event.target.value);setError("");}} className={control}><option value="">保留收藏状态</option><option value="true">收藏</option><option value="false">取消收藏</option></select></label>
              <label className="min-w-0 text-sm">批量阅读状态<select name="bulkStatus" value={status} onChange={event=>{setStatus(event.target.value as ReaderState["status"]|"");setError("");}} className={control}><option value="">保留阅读状态</option>{Object.entries(statusLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
            </div>
          </>}
        </div>
        {review&&<section aria-label="确认批量整理" className="mt-4 space-y-3"><h2 ref={heading} tabIndex={-1} className="font-semibold">确认整理{chosen.length}篇文章</h2>
          {kind==="state"?<><p>收藏：{starred?starred==="true"?"收藏":"取消收藏":"保留"}</p><p>阅读状态：{status?statusLabels[status]:"保留"}</p></>:<><p>分类：{category?filters.categories.find(c=>c.id===category)?.name:"不改变"}</p><p>添加主题：{additions.map(t=>t.name).join("、")||"无"}</p><p>移除主题：{removals.map(t=>t.name).join("、")||"无"}</p></>}
          <ul tabIndex={0} aria-label="待整理文章" className="max-h-[min(30dvh,16rem)] list-disc space-y-1 overflow-y-auto break-words pl-5">{chosen.map(item=><li key={item.id}>{item.title}</li>)}</ul>
          <p className="text-sm text-ink-3">任一文章发生冲突，整批都不会保存。整理后，不再符合当前筛选的文章会移出列表。</p>
        </section>}
        <div className="mt-5 flex flex-wrap gap-3">
          {review&&<button key="back" type="button" className={button} onClick={()=>setReview(false)}>返回调整</button>}
          {review?<button key="confirm" type="button" onClick={()=>void submit()} className="min-h-12 rounded-control bg-accent px-4 text-accent-contrast disabled:opacity-50">{saving?"整理中…":`确认整理${chosen.length}篇`}</button>
            :<button key="check" ref={check} type="submit" className="min-h-12 rounded-control bg-accent px-4 text-accent-contrast disabled:opacity-50">检查批量变更</button>}
        </div>
      </fieldset>
    </form>
    {error&&<div className="mt-4"><p role="alert" className="text-hot">{error}</p><button type="button" disabled={busy} className={button+" mt-3"} onClick={()=>{reset();setMessage("");void revalidator.revalidate();}}>重新载入列表并清除选择</button></div>}
        </Dialog.Content>
      </Dialog.Overlay>
    </Dialog.Portal>
    </Dialog.Root>
    {message&&<p ref={feedback} tabIndex={-1} role="status" className="my-3 scroll-mt-24 text-sm">{message}</p>}
    <fieldset disabled={busy} className="min-w-0"><legend className="sr-only">筛选结果</legend><ol className="divide-y divide-line">{items.map(item=><li className="flex min-w-0 gap-3 py-4" key={item.id}>
      <label className="flex min-h-12 w-12 shrink-0 cursor-pointer items-start justify-center pt-2"><input type="checkbox" name="article" value={item.id} checked={selected.includes(item.id)} onChange={event=>select(event.target.checked?[...selected,item.id]:selected.filter(id=>id!==item.id))} className="size-4 scroll-mt-24 accent-accent"/><span className="sr-only">选择 {item.title}</span></label>
      <div className="min-w-0 flex-1"><Link className="scroll-mt-24 break-words text-lg text-accent" to={withLibrarySearch("/admin/reader/articles/"+item.id,returnSearch)}>{item.title}</Link><p className="mt-1 text-sm text-ink-3">{item.source} · {statusLabels[item.state.status]} {item.state.starred?"· 已收藏":""} {item.withdrawn?"· 已下架":""}</p>
        {item.category!==undefined&&<p className="mt-1 break-words text-sm text-ink-3">分类：{item.category?(categoryNames.get(item.category)??item.category):"待分类"}
          {!!item.topicSlugs?.length&&<> · 主题：{item.topicSlugs.map(slug=>topicNames.get(slug)??slug).join("、")}</>}</p>}
        {item.note&&<LibraryNote key={item.id+':'+item.note.updatedAt} articleId={item.id} snippet={item.note.snippet} updatedAt={item.note.updatedAt}
          returnSearch={returnSearch} hit={item.matches.find(match=>match.field==='note')}/>}
        {item.annotationCount>0&&<><LibraryPassages key={item.id+':'+item.annotationCount+':'+item.annotationUpdatedAt} articleId={item.id} count={item.annotationCount} returnSearch={returnSearch}
          hits={item.matches.filter(match=>match.field==='annotation'||match.field==='excerpt')}/>
          {item.annotationUpdatedAt&&<p className="text-sm text-ink-3">划线更新：<time dateTime={item.annotationUpdatedAt}>{fullDateTime(item.annotationUpdatedAt)}</time></p>}</>}
        {item.matches.length>0&&<div className="mt-3 space-y-2 text-sm leading-relaxed">{item.matches.filter(match=>match.field!=='annotation'&&match.field!=='excerpt'&&(!item.note||match.field!=='note')).map(match=><p key={match.field} className="break-words"><span className="font-medium">{matchLabels[match.field]}：</span>{match.snippet}</p>)}</div>}</div>
    </li>)}</ol></fieldset>
    {!items.length&&<p className="py-4">{hasCursor?"这一页已没有符合条件的文章。":"没有符合条件的文章。"}</p>}
  </div>;
}
