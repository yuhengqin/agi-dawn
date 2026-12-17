import {StatusBar} from "../../../apps/web/app/components/ui/StatusBar.tsx";
import {useEffect,useRef,useState} from 'react';
import {Link,useLocation} from 'react-router';
import {fullDateTime} from '../../../apps/web/app/lib/format.ts';
import {ArticleBody} from '../../../apps/web/app/features/item/ArticleBody.tsx';
import {ReadingDisplay} from '../../../apps/web/app/features/item/ReadingDisplay.tsx';
import {ownerMe,ownerRequest} from '../client.ts';
import {researchBlockSelector,type SnapshotView} from '../contracts.ts';
import {useCurrentSection} from '../../../apps/web/app/lib/motion.ts';
import {useContainedScroll} from '../../../apps/web/app/components/ui/Page.tsx';
import {useReadingPosition} from './useReadingPosition.ts';
import {libraryReturn,withLibrarySearch} from '../library-navigation.ts';

// An attachment streams directly to the browser. Only a document (including an
// HTTP error) loads in the frame. There is no browser event for a completed save.
function OfflineZip({id}:{id:string}){
  const [attempt,setAttempt]=useState(0);
  const [state,setState]=useState<'idle'|'waiting'|'check'|'failed'>('idle');
  useEffect(()=>{
    if(state!=='waiting')return;
    const timer=setTimeout(()=>setState('check'),8000);
    return ()=>clearTimeout(timer);
  },[state]);
  const start=()=>{setState('waiting');setAttempt(value=>value+1);};
  const path='/api/admin/reader/snapshots/'+id+'/export.zip';
  return <>
    <a className="text-accent underline" href={path} aria-disabled={state==='waiting'} onClick={event=>{
      event.preventDefault();
      if(state!=='waiting')start();
    }}>{state==='waiting'?'正在请求离线 ZIP…':'下载离线 ZIP'}</a>
    {attempt>0&&state!=='failed'&&<iframe key={attempt} hidden title="离线正文下载" src={path}
      onLoad={()=>{
        setState('failed');
        // A rejected download bypasses ownerRequest. Recheck the session without repeating the export.
        void ownerMe().catch(()=>{/* A 401 ends the session. Keep other failures local. */});
      }}/>}
    {state==='check'&&<span role="status">请在浏览器下载列表中查看进度。未开始时可重新下载。</span>}
    {state==='failed'&&<StatusBar error>离线 ZIP 下载失败。
      <button type="button" className="text-accent underline" onClick={start}>重试下载</button></StatusBar>}
  </>;
}

export default function SnapshotReading({snapshot,libraryReturnSearch}:{snapshot:SnapshotView;libraryReturnSearch:string}){
  const [retry,setRetry]=useState<'idle'|'sending'|'queued'|'complete'|'unknown'>('idle');
  const [checkingPosition,setCheckingPosition]=useState(false);
  async function retryImages(){
    if(retry!=='idle')return;
    setRetry('sending');
    try{
      const result=await ownerRequest<{queued:boolean}>('/api/admin/reader/snapshots/'+snapshot.id+'/retry','POST',{});
      setRetry(result?.queued===true?'queued':result?.queued===false?'complete':'unknown');
    }catch{setRetry('unknown');}
  }
  const [message,setMessage]=useState('');
  const root=useRef<HTMLDivElement>(null),mobile=useRef<HTMLDetailsElement>(null),[open,setOpen]=useState(false);
  const [directory,overscroll]=useContainedScroll<HTMLDivElement>();
  const outline=snapshot.outline??[],[current,go]=useCurrentSection(outline.map(entry=>entry.id),outline.length>0);
  const reading=useReadingPosition(snapshot,root);
  const {hash,pathname,state}=useLocation();
  useEffect(()=>{
    const match=/^#research-block-(\d{1,8})$/.exec(hash);
    if(!match)return;
    const target=root.current?.querySelectorAll<HTMLElement>(researchBlockSelector)[Number(match[1])];
    if(!target){setMessage('无法定位摘录，请在下方原文中查找。');return;}
    const previous=target.getAttribute('tabindex');
    target.setAttribute('tabindex','-1');target.setAttribute('data-research-match','');
    target.focus({preventScroll:true});target.scrollIntoView({block:'center',behavior:'instant'});
    return ()=>{
      target.removeAttribute('data-research-match');
      if(previous===null)target.removeAttribute('tabindex');else target.setAttribute('tabindex',previous);
    };
  },[hash,snapshot.id]);
  const jump=(id:string)=>{reading.navigate();if(mobile.current)mobile.current.open=false;go(id);const target=document.getElementById(id);target?.setAttribute('tabindex','-1');target?.focus({preventScroll:true});};
  const entries=(label:string)=><nav aria-label={label}><ol className="space-y-1">{outline.map(entry=><li key={entry.id} style={{paddingLeft:(entry.level-2)*12}}><a className={'block min-h-11 py-2 text-sm leading-relaxed '+(current===entry.id?'font-semibold text-accent underline':'text-ink-3 hover:text-ink')} href={'#'+entry.id} aria-current={current===entry.id?'location':undefined} onClick={event=>{event.preventDefault();jump(entry.id);}}>{entry.text}</a></li>)}</ol></nav>;
  const missing=snapshot.resources.filter(resource=>resource.status!=='ready');
  return <>
    <p className="my-3 text-sm text-ink-3">{pathname.startsWith("/admin/reader/snapshots/")?"已保存的原文快照":"当前原文"} · 第 {snapshot.bodyRevision} 版
      {snapshot.createdAt&&<> · 保存于 <time dateTime={snapshot.createdAt}>{fullDateTime(snapshot.createdAt)}</time></>} · {snapshot.sourceName}{snapshot.author?' · '+snapshot.author:''}</p>
    <div className="my-3 flex flex-wrap gap-4 text-sm">
      <OfflineZip key={snapshot.id} id={snapshot.id}/>
      <a className="text-accent underline" href={snapshot.originalUrl} target="_blank" rel="noreferrer">对照原文</a>
      {missing.length>0&&<button className="text-accent underline" disabled={retry!=='idle'} onClick={retryImages}>{retry==='sending'?'提交中…':'重试缺失图片'}</button>}
      {retry==='queued'&&<p role="status">已提交图片重试任务，请稍后刷新查看结果。</p>}
      {retry==='complete'&&<p role="status">图片已归档完成，无需重试。请刷新查看。</p>}
      {retry==='unknown'&&<StatusBar error>图片重试结果未确认，请刷新核对后再试。</StatusBar>}
    </div>
    {message&&<p role="status">{message}</p>}{snapshot.issues.map((issue,index)=><p className="my-2 text-sm text-ink-3" key={index}>{issue.message}</p>)}
    {snapshot.quality==='partial'&&!snapshot.issues.length&&<p className="my-3 text-sm text-ink-3">正文可能缺少部分内容，请对照原文。</p>}
    {missing.length>0&&<p className="my-2 text-sm text-ink-3">有 {missing.length} 张图片暂不可用，离线 ZIP 也会缺少这些图片。</p>}
    <ReadingDisplay/>
    <div className={reading.error||checkingPosition&&(reading.loading||reading.offer?.position||reading.offer?.previous)
      ?"fixed bottom-5 left-1/2 z-40 w-max max-w-[80vw] -translate-x-1/2 rounded-panel border border-line bg-raised px-4 py-2 text-sm shadow-lg"
      :"my-3 text-sm empty:hidden"} aria-label="继续阅读">
      {reading.loading&&<p className="text-ink-3">正在载入阅读位置…</p>}
      {reading.offer?.position&&<button className="min-h-11 rounded-control border border-line px-4 text-accent" onClick={reading.resume}>继续阅读（{Math.round(reading.offer.position.progress*100)}%）</button>}
      {reading.offer?.previous&&<p className="text-ink-3">上次阅读的位置与这篇正文不匹配。<Link state={libraryReturn(state)} className="text-accent underline" to={withLibrarySearch('/admin/reader/snapshots/'+reading.offer.previous.snapshotId,libraryReturnSearch)}>打开上次阅读的原文</Link></p>}
      {checkingPosition&&!reading.error&&!reading.loading&&reading.offer&&<button className="ml-3 min-h-11 text-accent underline" onClick={()=>setCheckingPosition(false)}>留在此处</button>}
      {reading.error&&<p role="alert" className="text-hot">{reading.error} <button className="min-h-11 text-accent underline" disabled={reading.loading} onClick={()=>{setCheckingPosition(true);reading.reload();}}>载入阅读位置</button></p>}
    </div>
    <div className="relative grid gap-8 lg:grid-cols-[minmax(0,1fr)_200px]">
      <div className="min-w-0">
        {outline.length>0&&<details ref={mobile} onToggle={event=>setOpen(event.currentTarget.open)} className="sticky top-20 z-20 mb-5 border-y border-line bg-bg lg:hidden"><summary aria-label={open?'收起文章目录':'展开文章目录'} className="cursor-pointer truncate py-3 text-sm font-medium">文章目录 · {outline.find(entry=>entry.id===current)?.text??'选择章节'}</summary><div className="absolute inset-x-0 max-h-[55dvh] overflow-y-auto overscroll-contain border border-line bg-bg p-4 shadow-sm">{entries('折叠文章目录')}</div></details>}
        <div id="reader-body" ref={root} className="min-w-0"><ArticleBody html={snapshot.bodyHtml}/></div>
      </div>
      <aside className="hidden min-w-0 lg:block"><div ref={directory} className={'sticky top-6 max-h-[calc(100dvh-3rem)] overflow-y-auto '+overscroll}>{outline.length>0&&<><h2 className="mb-3 text-sm font-semibold">文章目录</h2>{entries('文章目录')}</>}</div></aside>
    </div>
  </>;
}
