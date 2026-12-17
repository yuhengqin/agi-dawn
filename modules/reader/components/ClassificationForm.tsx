import {toast} from "../../../apps/web/app/components/ui/Toast.tsx";
import {useEffect,useState} from "react";
import {Link,useOutletContext} from "react-router";
import {OwnerRequestError,ownerRequest} from "../client.ts";
import type {ClassifiedArticle,LibraryFilters} from "../contracts.ts";

export default function ClassificationForm({article,categories,topics,onDirtyChange}:{article:ClassifiedArticle;categories:LibraryFilters["categories"];topics:LibraryFilters["topics"];onDirtyChange:(value:boolean)=>void}){
  const [current,setCurrent]=useState(article),[category,setCategory]=useState(article.category??"uncategorized"),[selected,setSelected]=useState(article.topicSlugs);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState("");
  const {expireSession}=useOutletContext<{expireSession:()=>void}>();
  const base="/api/admin/reader/articles/"+article.id;
  const dirty=category!==(current.category??"uncategorized")||selected.length!==current.topicSlugs.length||selected.some(slug=>!current.topicSlugs.includes(slug));
  useEffect(()=>{onDirtyChange(dirty);return ()=>onDirtyChange(false);},[dirty,onDirtyChange]);
  const [review,setReview]=useState(false);
  const accept=(value:ClassifiedArticle)=>{setCurrent(value);setCategory(value.category??"uncategorized");setSelected(value.topicSlugs);};
  const command=async(work:()=>Promise<void>)=>{
    setBusy(true);setMessage("");setError("");
    try{await work();}catch(error){
      if(error instanceof OwnerRequestError&&error.status===401)expireSession();
      else {setReview(true);setError(error instanceof OwnerRequestError&&error.status===409?"保存冲突，重新载入后可核对当前选择。":"未确认保存结果，请重新载入核对。");}
    }finally{setBusy(false);}
  };
  return <form id="classification" tabIndex={-1} className="my-8 border-y border-line py-5" aria-label="文章分类与主题" aria-busy={busy} onSubmit={event=>{event.preventDefault();void command(async()=>{
    if(!dirty||review)return;
    const value=await ownerRequest<ClassifiedArticle>(base+"/classification","PATCH",{expectedVersion:current.classificationVersion,category,topicSlugs:selected});accept(value);toast("分类与主题已保存");
  });}}><fieldset disabled={busy} className="min-w-0" onChange={()=>setMessage('')}><legend className="sr-only">文章分类与主题</legend>
    <div className="flex flex-wrap items-end gap-4"><label className="min-w-0 text-sm">文章分类<select name="category" value={category} onChange={event=>setCategory(event.target.value)} className="mt-1 block min-h-9 max-w-full rounded-control border border-line bg-surface px-3 text-base">{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><Link to="/admin/reader/taxonomy#categories" className="flex min-h-9 items-center text-accent underline">新增或改名</Link></div>
    <fieldset className="mt-5 min-w-0"><legend className="font-medium">技术主题（可多选）</legend><Link to="/admin/reader/taxonomy#topics" className="inline-flex min-h-9 items-center text-accent underline">新增或编辑主题</Link><div className="mt-2 grid gap-x-6 sm:grid-cols-2 xl:grid-cols-3">{topics.map(topic=><label key={topic.slug} className="flex min-h-9 min-w-0 cursor-pointer items-center gap-3 py-2"><input type="checkbox" name="topicSlugs" value={topic.slug} checked={selected.includes(topic.slug)} onChange={event=>setSelected(event.target.checked?[...selected,topic.slug]:selected.filter(slug=>slug!==topic.slug))} className="size-4 shrink-0 accent-accent"/><span>{topic.name}</span></label>)}</div></fieldset>
    <p className="mt-2 text-sm text-ink-3">其他已有标签会保留。</p>
    {dirty&&<p className="mt-2 text-sm text-ink-3">分类与主题尚未保存</p>}
    <div className="mt-4 flex flex-wrap gap-3"><button type="submit" disabled={!dirty||review} className="min-h-9 rounded-control bg-accent px-4 text-accent-contrast disabled:opacity-50">{busy?"处理中…":"保存分类与主题"}</button>{review&&<button type="button" className="min-h-9 rounded-control border border-line px-4" onClick={()=>void command(async()=>{
      const {article:latest}=await ownerRequest<{article:ClassifiedArticle}>(base);
      const savedCategory=latest.category??'uncategorized';
      const categoryChanged=category!==(current.category??'uncategorized');
      const removed=current.topicSlugs.filter(slug=>!selected.includes(slug));
      const added=selected.filter(slug=>!current.topicSlugs.includes(slug));
      setSelected([...new Set([...latest.topicSlugs.filter(slug=>!removed.includes(slug)),...added])]);
      if(!categoryChanged)setCategory(savedCategory);
      setCurrent(latest);setReview(false);
      const name=categories.find(c=>c.id===savedCategory)?.name??savedCategory;
      setMessage('已核对最新版本。当前保存的分类为「'+name+'」，你的选择已保留。');
    })}>重新载入分类与主题</button>}</div>
  </fieldset>{error&&<p role="alert" className="mt-3 text-hot">{error}</p>}{message&&<p role="status" className="mt-3">{message}</p>}</form>;
}
