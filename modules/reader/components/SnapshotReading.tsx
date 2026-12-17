import {toast} from "../../../apps/web/app/components/ui/Toast.tsx";
import {useEffect,useRef,useState} from 'react';
import {Link,useLocation} from 'react-router';
import {fullDateTime} from '../../../apps/web/app/lib/format.ts';
import {ArticleBody} from '../../../apps/web/app/features/item/ArticleBody.tsx';
import {ReadingDisplay} from '../../../apps/web/app/features/item/ReadingDisplay.tsx';
import {ownerRequest} from '../client.ts';
import {researchBlockSelector,type SnapshotView} from '../contracts.ts';
import {useCurrentSection} from '../../../apps/web/app/lib/motion.ts';
import {useContainedScroll} from '../../../apps/web/app/components/ui/Page.tsx';
import {useReadingPosition} from './useReadingPosition.ts';
import {libraryReturn,withLibrarySearch} from '../library-navigation.ts';

export default function SnapshotReading({snapshot,libraryReturnSearch}:{snapshot:SnapshotView;libraryReturnSearch:string}){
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
      <a className="text-accent underline" href={'/api/admin/reader/snapshots/'+snapshot.id+'/export.zip'}>下载离线 ZIP</a>
      <a className="text-accent underline" href={snapshot.originalUrl} target="_blank" rel="noreferrer">对照原文</a>
      {missing.length>0&&<button className="text-accent underline" onClick={async()=>{try{await ownerRequest('/api/admin/reader/snapshots/'+snapshot.id+'/retry','POST',{});setMessage('');toast('已提交图片重试任务，请稍后刷新','ok',{duration:4000});}catch(error){setMessage(error instanceof Error?error.message:'重试失败');}}}>重试缺失图片</button>}
    </div>
    {message&&<p role="status">{message}</p>}{snapshot.issues.map((issue,index)=><p className="my-2 text-sm text-ink-3" key={index}>{issue.message}</p>)}
    {snapshot.quality==='partial'&&!snapshot.issues.length&&<p className="my-3 text-sm text-ink-3">正文可能缺少部分内容，请对照原文。</p>}
    {missing.length>0&&<p className="my-2 text-sm text-ink-3">有 {missing.length} 张图片暂不可用，离线 ZIP 也会缺少这些图片。</p>}
    <ReadingDisplay/>
    <div className="my-3 text-sm empty:hidden" aria-label="继续阅读">
      {reading.loading&&<p className="text-ink-3">正在载入阅读位置…</p>}
      {reading.offer?.position&&<button className="min-h-11 rounded-control border border-line px-4 text-accent" onClick={reading.resume}>继续阅读（{Math.round(reading.offer.position.progress*100)}%）</button>}
      {reading.offer?.previous&&<p className="text-ink-3">上次阅读的位置与这篇正文不匹配。<Link state={libraryReturn(state)} className="text-accent underline" to={withLibrarySearch('/admin/reader/snapshots/'+reading.offer.previous.snapshotId,libraryReturnSearch)}>打开上次阅读的原文</Link></p>}
      {reading.error&&<p role="alert" className="text-hot">{reading.error} <button className="min-h-11 text-accent underline" disabled={reading.loading} onClick={reading.reload}>载入阅读位置</button></p>}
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
