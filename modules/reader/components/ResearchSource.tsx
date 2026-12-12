import {useEffect,useRef,useState} from 'react';
import {Link,useLocation} from 'react-router';
import {ownerRequest,OwnerRequestError} from '../client.ts';
import {researchFields,type ResearchContext} from '../contracts.ts';
import {passageHash} from './passage-text.ts';
import PassageEntries from './PassageEntries.tsx';

export default function ResearchSource({articleId}:{articleId:string}){
  const {hash}=useLocation();
  if(!hash.startsWith('#excerpt:'))return null;
  return <Excerpt key={articleId+hash} articleId={articleId} hash={hash}/>;
}

function Excerpt({articleId,hash}:{articleId:string;hash:string}){
  const [context,setContext]=useState<ResearchContext|null>(null),[error,setError]=useState('');
  const root=useRef<HTMLElement>(null);
  useEffect(()=>{
    const match=/^#excerpt:((?:mark|note|article|translation):[\w-]{1,80}):([a-f0-9]{32}):(\d{1,8})$/.exec(hash);
    if(!match){setError('摘录地址无效，请从书库研究中重新打开。');return;}
    const abort=new AbortController();
    ownerRequest<ResearchContext>('/api/admin/reader/articles/'+encodeURIComponent(articleId)+'/excerpt','POST',
      {key:match[1],fingerprint:match[2],part:Number(match[3])},{signal:abort.signal})
      .then(value=>{if(!abort.signal.aborted)setContext(value);})
      .catch(err=>{if(!abort.signal.aborted)setError(err instanceof OwnerRequestError&&err.status===409?err.message:'未能载入摘录，请刷新后重试。');});
    return ()=>abort.abort();
  },[articleId,hash]);
  useEffect(()=>{
    if(!context&&!error)return;
    root.current?.focus({preventScroll:true});
    root.current?.scrollIntoView({block:'center',behavior:'instant'});
  },[context,error]);
  return <section ref={root} tabIndex={-1} aria-label="研究摘录" className="my-6 space-y-3 border-l-2 border-accent px-5 py-3">
    {error?<p role="alert">{error}</p>:!context?<p role="status">正在核对出处…</p>:<>
      <h2 className="text-base font-semibold">研究摘录 · {researchFields[context.hit.field]}</h2>
      {context.mark?<PassageEntries marks={[context.mark]} bodyKey={context.currentBodyKey??undefined}
        actions={mark=>context.currentBodyKey===mark.bodyKey?<Link to={'/items/'+articleId+passageHash(mark.bodyKey,mark)}>定位原文</Link>:
          <span>当前正文与摘录的版本不匹配或已不可用。</span>}/>:<>
        {context.before&&<p className="whitespace-pre-wrap text-sm text-ink-3">{context.before}</p>}
        <blockquote className="whitespace-pre-wrap leading-loose">{context.hit.text}</blockquote>
        {context.after&&<p className="whitespace-pre-wrap text-sm text-ink-3">{context.after}</p>}
        {context.hit.field==='note'&&<a className="text-accent underline" href="#private-notes">查看整篇笔记</a>}
        {context.hit.field==='translation'&&<Link className="text-accent underline" to={'/items/'+articleId}>阅读当前译文</Link>}
      </>}
    </>}
  </section>;
}
