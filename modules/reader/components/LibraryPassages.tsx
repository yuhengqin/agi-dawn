import {useEffect,useState} from 'react';
import {Link,useOutletContext} from 'react-router';
import {ownerRequest,OwnerRequestError} from '../client.ts';
import type {ArticleAnnotations,LibraryMatch} from '../contracts.ts';
import PassageEntries from './PassageEntries.tsx';
import {passageHash} from './passage-text.ts';

export default function LibraryPassages({articleId,count,returnSearch,hits}:{articleId:string;count:number;returnSearch:string;hits:LibraryMatch[]}){
  const [open,setOpen]=useState(false),[attempt,setAttempt]=useState(0);
  const [result,setResult]=useState<ArticleAnnotations|null>(null),[error,setError]=useState(false);
  const {expireSession}=useOutletContext<{expireSession:()=>void}>();
  useEffect(()=>{
    if(!open)return;
    const abort=new AbortController();
    setResult(null);setError(false);
    ownerRequest<ArticleAnnotations>('/api/admin/reader/articles/'+articleId+'/annotations?location=true','GET',undefined,{signal:abort.signal})
      .then(value=>{if(!abort.signal.aborted)setResult(value);})
      .catch(err=>{if(abort.signal.aborted)return;if(err instanceof OwnerRequestError&&err.status===401)expireSession();else setError(true);});
    return ()=>abort.abort();
  },[articleId,open,attempt,expireSession]);
  return <><details className="mt-2" onToggle={event=>{const shown=event.currentTarget.open;setOpen(shown);if(!shown)setResult(null);}}>
    <summary className="w-fit cursor-pointer py-2 text-sm font-medium">划线与选区笔记（{open&&result?result.items.length:count}）</summary>
    {open&&(error?<p role="alert">划线载入失败。 <button type="button" className="text-accent underline" onClick={()=>setAttempt(n=>n+1)}>重试</button></p>
      :!result?<p role="status">正在载入划线…</p>:!result.items.length?<p>本文的划线已清空。</p>:<>
        <PassageEntries marks={result.items} bodyKey={result.currentBodyKey??undefined} actions={mark=>result.currentBodyKey===mark.bodyKey&&<Link to={'/items/'+articleId+passageHash(mark.bodyKey,mark)}
          state={{returnToList:{to:'/admin/reader'+returnSearch}}}>定位原文</Link>}/>
        {!result.currentBodyKey&&<p className="mt-2 text-sm text-ink-3">当前正文不可访问，已保存的摘录仍可在此回顾。</p>}</>)}
  </details>
  {!open&&hits.map(hit=><p key={hit.field} className="break-words text-sm leading-relaxed">
    <span className="font-medium">{hit.field==='excerpt'?'划线摘录':'选区笔记'}：</span>{hit.snippet}</p>)}</>;
}
