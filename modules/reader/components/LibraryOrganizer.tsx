import {dismissToast,toast} from "../../../apps/web/app/components/ui/Toast.tsx";
import {IconBookmarkMinus} from "../../../apps/web/app/components/icons.tsx";
import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {Link,useLocation,useOutletContext,useRevalidator} from "react-router";
import * as Dialog from "@radix-ui/react-dialog";
import {OwnerRequestError,ownerRequest} from "../client.ts";
import type {BulkClassificationPatch,BulkClassificationResult,BulkReaderStatePatch,BulkReaderStateResult,ReaderLibrary,ReaderState} from "../contracts.ts";
import {libraryTrail,withLibrarySearch} from "../library-navigation.ts";
import {BODY_LABEL} from "../../../apps/web/app/features/admin/labels.ts";
import {fullDateTime} from "../../../apps/web/app/lib/format.ts";
import NoteBatchExport from './NoteBatchExport.tsx';
import LibraryNote from './LibraryNote.tsx';
import LibraryPassages from './LibraryPassages.tsx';

const control="mt-1 block min-h-9 w-full min-w-0 rounded-control border border-line bg-surface px-3 text-base focus-visible:outline-2 focus-visible:outline-accent";
const button="min-h-9 rounded-control border border-line-strong px-3 text-sm disabled:opacity-50";
const matchLabels={title:"标题",summary:"摘要",body:"正文",note:"整篇笔记",excerpt:"划线摘录",annotation:"选区笔记"};
const statusLabels={'to-read':"待读",reading:"在读",read:"已读"};

export default function LibraryOrganizer({items,filters,navigating,returnSearch,hasCursor,reviewNotes}:{
  items:ReaderLibrary["items"];
  filters:ReaderLibrary["filters"];
  navigating:boolean;
  returnSearch:string;
  hasCursor:boolean;
  reviewNotes:boolean;
}){
  const [selected,setSelected]=useState<string[]>([]),[category,setCategory]=useState("");
  const [topicSearch,setTopicSearch]=useState("");
  const visibleTopics=filters.topics.filter(t=>(t.name+" "+t.definition).toLowerCase().includes(topicSearch.trim().toLowerCase()));
  const [actions,setActions]=useState<Record<string,"add"|"remove"|"">>({}),[review,setReview]=useState(false),[editing,setEditing]=useState(false);
  const [kind,setKind]=useState<"classification"|"state">("classification"),[starred,setStarred]=useState(""),[status,setStatus]=useState<ReaderState["status"]|"">("");
  const [saving,setSaving]=useState(false),[exporting,setExporting]=useState(false),[error,setError]=useState("");
  const savingRef=useRef(false),selectAll=useRef<HTMLInputElement>(null),trigger=useRef<HTMLButtonElement>(null);
  const results=useRef<HTMLDivElement>(null);
  const dialog=useRef<HTMLDivElement>(null),heading=useRef<HTMLHeadingElement>(null),check=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{
    if(!editing)return;
    if(review){
      if(dialog.current)dialog.current.scrollTop=0;
      heading.current?.focus({preventScroll:true});
    }else check.current?.focus();
  },[review]);
  const {expireSession,sessionViews}=useOutletContext<{expireSession:()=>void;sessionViews:Map<string,unknown>}>(),revalidator=useRevalidator();
  const location=useLocation();
  const articleState={libraryKey:location.key,libraryTrail:libraryTrail(location.state)};
  const remember=(id:string)=>sessionViews.set("reader.list.position",{id,key:location.key,y:window.scrollY});
  useLayoutEffect(()=>{
    const saved=sessionViews.get("reader.list.position") as {id:string;key:string;y:number}|undefined;
    if(!saved || saved.key!==location.state?.libraryKey)return;
    const frame=requestAnimationFrame(()=>{
      if(document.activeElement!==document.body)return;
      const link=document.getElementById("library-article-"+saved.id);
      if(!link)return;
      window.scrollTo({top:saved.y,behavior:"instant"});
      link.focus({preventScroll:true});
      const rect=link.getBoundingClientRect();
      if(rect.top<0||rect.bottom>innerHeight)link.scrollIntoView({block:"center",behavior:"instant"});
    });
    return ()=>cancelAnimationFrame(frame);
  },[location.key,sessionViews]);
  const busy=saving||navigating||revalidator.state!=="idle",chosen=items.filter(item=>selected.includes(item.id));
  const additions=filters.topics.filter(topic=>actions[topic.slug]==="add"),removals=filters.topics.filter(topic=>actions[topic.slug]==="remove");
  const categoryNames=new Map(filters.categories.map(item=>[item.id,item.name]));
  const topicNames=new Map(filters.topics.map(item=>[item.slug,item.name]));
  const reset=()=>{setSelected([]);setTopicSearch("");setCategory("");setActions({});setKind("classification");setStarred("");setStatus("");setReview(false);setEditing(false);setError("");};
  // A refreshed result page must never retain hidden selections or old versions.
  useEffect(()=>{reset();},[items]);
  useEffect(()=>{if(selectAll.current)selectAll.current.indeterminate=chosen.length>0&&chosen.length<items.length;},[chosen.length,items.length]);
  const select=(ids:string[])=>{setSelected(ids);setReview(false);setError("");};
  const starFocus=useRef<{id:string;index:number}|null>(null);
  const [pendingStar,setPendingStar]=useState("");
  const [starError,setStarError]=useState("");
  useLayoutEffect(()=>{
    if(busy||!starFocus.current)return;
    const {id,index}=starFocus.current;
    starFocus.current=null;
    if(document.activeElement!==document.body)return;
    const next=items.find(item=>item.id===id)??items[Math.min(index,items.length-1)];
    const target=next?document.getElementById("library-star-"+next.id):results.current;
    target?.focus({preventScroll:true});
    const rect=target?.getBoundingClientRect();
    if(rect&&(rect.top<0||rect.bottom>innerHeight))target?.scrollIntoView({block:"nearest"});
  },[busy,items]);
  const toggleStar=async(item:ReaderLibrary["items"][number],button:HTMLButtonElement)=>{
    if(savingRef.current || busy || chosen.length)return;
    if(document.activeElement===button)starFocus.current={id:item.id,index:items.indexOf(item)};
    setStarError("");setPendingStar(item.id);
    savingRef.current=true;setSaving(true);setError("");
    try{
      const next=await ownerRequest<ReaderState>("/api/admin/reader/articles/"+item.id+"/state","PATCH",{expectedVersion:item.state.version,starred:!item.state.starred});
      if(next.articleId!==item.id||next.starred!==!item.state.starred||!Number.isSafeInteger(next.version))throw new Error("收藏结果未确认");
      if(!next.starred&&new URLSearchParams(returnSearch).get("starred")==="true"){
        toast("已取消收藏，文章已移出当前筛选","ok",{key:"star-"+item.id,icon:IconBookmarkMinus,action:{
          label:"撤销",pending:"正在恢复收藏…",failure:"未能确认收藏状态，请核对后重试。",run:async signal=>{
            try{
              const restored=await ownerRequest<ReaderState>("/api/admin/reader/articles/"+item.id+"/state","PATCH",
                {expectedVersion:next.version,starred:true},{signal});
              if(restored.articleId!==item.id||restored.starred!==true)throw new Error("收藏结果未确认");
              if(!signal.aborted)await revalidator.revalidate();
              return {text:"已恢复收藏"};
            }catch(error){
              if(error instanceof OwnerRequestError&&error.status===409){
                if(!signal.aborted)await revalidator.revalidate();
                return {text:"阅读状态已变化，请核对最新收藏状态。",tone:"warning"};
              }
              throw error;
            }
          },
        }});
      }else dismissToast("star-"+item.id);
      await revalidator.revalidate();
    }catch(error){
      if(error instanceof OwnerRequestError&&error.status===401)expireSession();
      else {
        setStarError(item.id);
        toast("未能确认收藏状态，请重新载入列表核对","error",{key:"star-"+item.id});
      }
    }finally{savingRef.current=false;setSaving(false);setPendingStar("");}
  };
  const toolbar=useRef<HTMLFieldSetElement>(null);
  const submit=async()=>{
    if(savingRef.current||busy||exporting)return;
    if(!chosen.length){setError("请先选择文章");return;}
    if(kind==="state"?!starred&&!status:!category&&!additions.length&&!removals.length){setError(kind==="state"?"请选择收藏或阅读状态操作":"请选择分类，或指定要添加、移除的主题");return;}
    if(!review){setError("");setReview(true);return;}
    const payload:BulkClassificationPatch|BulkReaderStatePatch=kind==="state"
      ?{articles:chosen.map(item=>({id:item.id,expectedVersion:item.state.version})),...(starred?{starred:starred==="true"}:{}),...(status?{status}:{})}
      :{articles:chosen.map(item=>({id:item.id,expectedVersion:item.classificationVersion})),...(category?{category:category==="uncategorized"?null:category}:{}),addTopicSlugs:additions.map(t=>t.slug),removeTopicSlugs:removals.map(t=>t.slug)};
    savingRef.current=true;setSaving(true);setError("");
    try{
      const result=await ownerRequest<BulkClassificationResult|BulkReaderStateResult>("/api/admin/reader/"+kind,"PATCH",payload);
      reset();toast(`已整理 ${result.selected} 篇文章，其中 ${result.changed} 篇有变更`,"ok",{duration:4000});
      await revalidator.revalidate();
    }catch(error){
      if(error instanceof OwnerRequestError&&error.status===401)expireSession();
      else if(error instanceof OwnerRequestError)setError(error.status===409?"保存冲突，整批未保存。当前选择和操作已保留，请重新载入列表后再整理。":`整批未保存：${error.message}`);
      else setError("未能确认保存结果，请重新载入列表核对后再整理。");
    }finally{savingRef.current=false;setSaving(false);}
  };
  return <div ref={results} tabIndex={-1} aria-busy={busy}>
    <Dialog.Root open={editing} onOpenChange={open=>{if(!busy){setEditing(open);if(!open)setReview(false);}}}>
    {items.length>0&&<fieldset disabled={busy} ref={toolbar} className={`min-w-0 border-y border-line bg-bg py-1 ${chosen.length?"lg:sticky lg:top-0 lg:z-10":""}`}><legend className="sr-only">选择本页文章</legend>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label className="flex min-h-8 cursor-pointer items-center gap-2 text-sm"><input ref={selectAll} type="checkbox" name="selectAll" checked={chosen.length===items.length} onChange={event=>select(event.target.checked?items.map(item=>item.id):[])} className="size-4 accent-accent"/>全选本页</label>
        {chosen.length>0?<><span aria-live="polite" className="min-w-18 text-sm text-ink-3">已选{chosen.length}篇</span>
        <button type="button" disabled={!chosen.length} className={button} onClick={()=>select([])}>取消选择</button>
        <Dialog.Trigger asChild><button ref={trigger} type="button" disabled={!chosen.length||exporting} className={button}>批量整理</button></Dialog.Trigger>
        <NoteBatchExport ids={chosen.map(item=>item.id)} result={items} blocked={busy} onBusy={setExporting}/>
        <span className="text-xs text-ink-3">翻页、筛选或重载会清除选择</span>
        </>:<span className="text-xs text-ink-3">选择文章后可批量整理、导出整篇笔记</span>}
      </div>
    </fieldset>}
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[75] grid place-items-center bg-ink/30 p-4">
        <Dialog.Content ref={dialog} className="max-h-[min(48rem,90dvh)] w-full max-w-2xl overflow-y-auto rounded-sheet bg-raised p-5 shadow-2xl ring-1 ring-line-strong"
          onCloseAutoFocus={event=>{
            event.preventDefault();
            if (trigger.current&&!trigger.current.matches(":disabled")) trigger.current.focus({preventScroll:true});
            else results.current?.focus();
          }}>
          <div className="flex items-center justify-between gap-4">
            <Dialog.Title className="text-lg font-semibold">批量整理</Dialog.Title>
            <Dialog.Close asChild><button type="button" disabled={busy} className={button}>关闭</button></Dialog.Close>
          </div>
          <Dialog.Description className="mt-1 text-sm text-ink-3">已选 {chosen.length} 篇，确认后才会保存。</Dialog.Description>
    <form method="post" action="/admin/reader" aria-label="批量整理文章" className="mt-4" onSubmit={event=>{event.preventDefault();if(!review)void submit();}}>
      <fieldset disabled={busy||exporting} className="min-w-0"><legend className="sr-only">批量整理操作</legend>
        <div hidden={review}>
          <fieldset className="min-w-0"><legend className="sr-only">整理内容</legend><div className="mt-1 flex flex-wrap gap-x-6 gap-y-2">{([{value:"classification",label:"分类与主题"},{value:"state",label:"收藏与阅读状态"}] as const).map(option=><label key={option.value} className="flex min-h-9 cursor-pointer items-center gap-3"><input type="radio" name="bulkKind" value={option.value} checked={kind===option.value} onChange={()=>{setKind(option.value);setError("");}} className="size-4 accent-accent"/>{option.label}</label>)}</div></fieldset>
          {kind==="classification"?<>
            <label className="mt-2 block text-sm">批量分类<select name="bulkCategory" value={category} onChange={event=>{setCategory(event.target.value);setError("");}} className={control}><option value="">不改变分类</option>{filters.categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
            <fieldset className="mt-3 min-w-0"><legend className="text-sm font-medium">主题操作</legend>
              <input type="search" aria-label="搜索主题" className={control} value={topicSearch}
                placeholder="搜索主题名称或说明" onChange={event=>setTopicSearch(event.target.value)}/>
              <p className="my-2 text-xs text-ink-3">添加 {additions.length} 项，移除 {removals.length} 项。再次点击取消，其他标签保留。</p>
              <div className="grid max-h-[min(25dvh,16rem)] gap-2 overflow-y-auto p-1 sm:grid-cols-2">
                {visibleTopics.map(topic=>
                  <div key={topic.slug} className="flex min-w-0 items-center gap-1 rounded-control bg-bg-sunk px-2 py-1 text-sm">
                    <span className="mr-auto [overflow-wrap:anywhere]" title={topic.definition}>{topic.name}</span>
                    {(["add","remove"] as const).map(value=>{
                      const active=actions[topic.slug]===value,label=value==="add"?"添加":"移除";
                      return <button key={value} type="button" aria-label={label+topic.name} aria-pressed={active}
                        className="min-h-8 shrink-0 rounded-control px-2 text-xs hover:underline aria-pressed:bg-ink aria-pressed:text-bg"
                        onClick={()=>{setActions({...actions,[topic.slug]:active?"":value});setError("");}}>{label}</button>;
                    })}
                  </div>)}
                {!visibleTopics.length&&<p className="text-sm">没有匹配的主题</p>}
              </div>
            </fieldset>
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
        <div className="sticky bottom-0 mt-3 flex flex-wrap justify-end gap-3 bg-raised py-2">
          {review&&<button key="back" type="button" className={button} onClick={()=>setReview(false)}>返回调整</button>}
          {review?<button key="confirm" type="button" onClick={()=>void submit()} className="min-h-9 rounded-control bg-accent px-4 text-accent-contrast disabled:opacity-50">{saving?"整理中…":`确认整理${chosen.length}篇`}</button>
            :<button key="check" ref={check} type="submit" className="min-h-9 rounded-control bg-accent px-4 text-accent-contrast disabled:opacity-50">检查批量变更</button>}
        </div>
      </fieldset>
    </form>
    {error&&<div className="mt-4"><p role="alert" className="text-hot">{error}</p><button type="button" disabled={busy} className={button+" mt-3"} onClick={()=>{reset();void revalidator.revalidate();}}>重新载入列表并清除选择</button></div>}
        </Dialog.Content>
      </Dialog.Overlay>
    </Dialog.Portal>
    </Dialog.Root>
    {!editing&&error&&<p role="alert" className="my-2 text-sm text-hot">{error} <button type="button" className="underline" onClick={()=>void revalidator.revalidate()}>重新载入列表</button></p>}
    <fieldset disabled={busy} className="min-w-0" onFocusCapture={event=>{
      const bottom=toolbar.current?.getBoundingClientRect().bottom;
      if(chosen.length&&bottom&&event.target.getBoundingClientRect().top<bottom)
        event.target.scrollIntoView({block:"center",behavior:"instant"});
    }}><legend className="sr-only">筛选结果</legend><ol className="divide-y divide-line">{items.map(item=><li className="flex min-w-0 gap-2 py-2.5" key={item.id}>
      <label className="flex min-h-9 w-7 shrink-0 cursor-pointer items-start justify-center pt-1.5"><input type="checkbox" name="article" value={item.id} checked={selected.includes(item.id)} onChange={event=>select(event.target.checked?[...selected,item.id]:selected.filter(id=>id!==item.id))} className="size-4 scroll-mt-24 accent-accent"/><span className="sr-only">选择 {item.title}</span></label>
      <div className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
        <div className="flex items-start justify-between gap-3">
          <Link id={"library-article-"+item.id} state={articleState} onClick={()=>remember(item.id)} className="scroll-mt-24 line-clamp-2 text-base font-medium leading-6 text-ink hover:text-accent" title={item.title} to={withLibrarySearch("/admin/reader/articles/"+item.id,returnSearch)}>{item.title}</Link>
          <button id={"library-star-"+item.id} type="button" aria-label={(item.state.starred?"取消收藏":"收藏")+" "+item.title} aria-pressed={item.state.starred} aria-busy={pendingStar===item.id}
            disabled={!!chosen.length} onClick={event=>void toggleStar(item,event.currentTarget)}
            className="min-h-7 shrink-0 rounded-control px-2 text-xs text-accent hover:bg-bg-sunk aria-pressed:bg-accent-soft disabled:opacity-50">{pendingStar===item.id?"更新中…":item.state.starred?"已收藏":"收藏"}</button>
        </div>
        {starError===item.id&&<p role="alert" className="text-sm text-hot">未能确认收藏状态，请核对后再试。
          <button type="button" className="min-h-8 underline" onClick={()=>{setStarError("");void revalidator.revalidate();}}>重新载入列表</button>
        </p>}
        <p className={`flex flex-wrap items-center gap-x-3 text-[13px] leading-5 text-ink-3 ${reviewNotes?"order-last mt-2":""}`}>
          <span>{item.source}</span>
          {item.discoveredAt&&<span title={"收录 "+fullDateTime(item.discoveredAt)}>{item.publishedAt?"发布":"收录"} {fullDateTime(item.publishedAt??item.discoveredAt)}</span>}
          <span>{statusLabels[item.state.status]}</span>
          {item.lastPosition&&<span>上次读到 {Math.round(item.lastPosition.progress*100)}%（原文第 {item.lastPosition.bodyRevision} 版）</span>}
          {item.bodyStatus&&<span>{item.bodyStatus==="ok"?"已提取正文":BODY_LABEL[item.bodyStatus]??item.bodyStatus}</span>}
          {item.withdrawn&&<span className="text-hot">已下架</span>}
          {item.category!==undefined&&<span>分类：{item.category?(categoryNames.get(item.category)??item.category):"待分类"}</span>}
          {!!item.topicSlugs?.length&&<span>主题：{item.topicSlugs.map(slug=>topicNames.get(slug)??slug).join("、")}</span>}
        </p>
        {item.note&&<LibraryNote articleState={articleState} remember={remember} key={item.id+':'+item.note.updatedAt} articleId={item.id} snippet={item.note.snippet} updatedAt={item.note.updatedAt}
          returnSearch={returnSearch} hit={item.matches.find(match=>match.field==='note')}/>}
        {item.annotationCount>0&&<><LibraryPassages key={item.id+':'+item.annotationCount+':'+item.annotationUpdatedAt} articleId={item.id} count={item.annotationCount} returnSearch={returnSearch}
          hits={item.matches.filter(match=>match.field==='annotation'||match.field==='excerpt')}/>
          {item.annotationUpdatedAt&&<p className="text-sm text-ink-3">划线更新：<time dateTime={item.annotationUpdatedAt}>{fullDateTime(item.annotationUpdatedAt)}</time></p>}</>}
        {item.matches.length>0&&<div className="empty:hidden mt-2 space-y-1 text-sm leading-relaxed">{item.matches.filter(match=>match.field!=='annotation'&&match.field!=='excerpt'&&(!item.note||match.field!=='note')).map(match=><p key={match.field} className="break-words"><span className="font-medium">{matchLabels[match.field]}：</span>{match.snippet}</p>)}</div>}</div>
    </li>)}</ol></fieldset>
    {!items.length&&<p className="py-4">{hasCursor?"这一页已没有符合条件的文章。":"没有符合条件的文章。"}</p>}
  </div>;
}
