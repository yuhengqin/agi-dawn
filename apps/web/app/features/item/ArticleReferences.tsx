import {useEffect,useId,useRef,useState,type RefObject} from 'react';
import {Link,useLocation,useNavigationType} from 'react-router';
import type {Discussion,ReaderItemDetail,ReferenceArticle,ReferenceContext,ReferenceEvidence} from '@agidawn/contracts/site';
import {IconChevronDown} from '../../components/icons';
import {readerDate} from '../../lib/format';
import {RelatedArticles} from './RelatedArticles';

type Group='outgoing'|'incoming'|'discussions';
type ListReturn={to:string;idx?:number}|null;
const labels={outgoing:'本文引用',incoming:'引用本文',discussions:'相关讨论'};
const path=(from:string,to:string)=>'/api/site/items/'+from+'/references/'+to;

function useEvidence<T>(url:string|null){
  const [attempt,retry]=useState(0);
  const [last,setLast]=useState<{url:string;attempt:number;data?:T;missing?:boolean}|null>(null);
  useEffect(()=>{
    if(!url){setLast(null);return;}
    const abort=new AbortController();
    fetch(url,{signal:abort.signal,cache:'no-store'}).then(async response=>{
      const data=response.ok?await response.json() as T:undefined;
      if(!abort.signal.aborted)setLast({url,attempt,data,missing:response.status===404});
    }).catch(()=>{if(!abort.signal.aborted)setLast({url,attempt});});
    return ()=>abort.abort();
  },[url,attempt]);
  const result=last?.url===url&&last.attempt===attempt?last:null;
  const status=!result?<p role="status">正在核对原文…</p>:result.missing?
    <p role="status">引用已更改或文章已不可见，请刷新页面。</p>:!result.data?
    <p role="alert">暂时无法核对原文。<button type="button" onClick={()=>retry(value=>value+1)}>重试</button></p>:null;
  return {data:result?.data,status,pending:!result};
}

export function CitationLocation({item,body}:{item:ReaderItemDetail;body:RefObject<HTMLDivElement|null>}){
  const location=useLocation(),navigation=useNavigationType();
  const restoring=navigation==='POP'&&typeof window!=='undefined'&&!!window.history.state?.articleReturn;
  const match=/^#cite-([\w-]{1,80})\.([a-f0-9]{64})$/.exec(location.hash);
  const target=restoring?undefined:match?.[1],key=match?.[2];
  const {data,status,pending}=useEvidence<ReferenceEvidence>(target?path(item.id,target):null);
  const context=data?.contexts.find(entry=>entry.key===key);
  const position=context?item.references?.positions[context.key]:undefined;
  const [missing,setMissing]=useState('');
  const notice=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(notice.current&&(!target||!pending)){
      notice.current.focus({preventScroll:true});
      notice.current.scrollIntoView({block:'center',behavior:'instant'});
    }
  },[location.key,target,pending,missing]);
  useEffect(()=>{
    if(position===undefined||!key)return;
    const anchor=body.current?.querySelectorAll<HTMLAnchorElement>('a[href]')[position];
    if(!anchor||!anchor.getClientRects().length){setMissing(key);return;}
    anchor.dataset.citation='';
    const frame=requestAnimationFrame(()=>{
      anchor.focus({preventScroll:true});
      anchor.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
    });
    return ()=>{cancelAnimationFrame(frame);delete anchor.dataset.citation;};
  },[position,key,location.key,body]);
  if(restoring||!location.hash.startsWith('#cite-'))return null;
  if(match&&data&&context&&position!==undefined&&missing!==key)return null;
  return <div ref={notice} className="article-citation-notice" tabIndex={-1}>
    {match&&status?status:<p role="status">正文已更新或当前版本无法对应这处引用。请从文末重新查看引文。</p>}
  </div>;
}

function Quote({context,from,to,label,state}:{context:ReferenceContext;from:string;to:string;label:string;state:unknown}){
  const location=useLocation();
  const source='/items/'+from;
  return <div className="article-quotation">
    <blockquote dir="auto">
      {context.card&&<span className="mb-1 block text-xs text-ink-3">链接卡片</span>}
      {context.before}<mark>{context.anchor}</mark>{context.after}
    </blockquote>
    <div className="flex flex-wrap items-center gap-x-3">
      <Link preventScrollReset state={state} to={source+(location.pathname===source?location.search:'')+'#cite-'+to+'.'+context.key}>{label}</Link>
      {context.fragment&&<span dir="auto">链接目标 {context.fragment}</span>}
    </div>
  </div>;
}

function Credit({article}:{article:ReferenceArticle}){
  const date=article.publishedAt??article.discoveredAt;
  return <div className="article-reference-credit"><span>{article.source}</span>
    <time dateTime={date}>{article.publishedAt?'':'收录于 '}{readerDate(date)}</time>
  </div>;
}

function Contexts({from,to,state}:{from:string;to:string;state:unknown}){
  const {data,status}=useEvidence<ReferenceEvidence>(path(from,to));
  if(!data)return status;
  return <div className="article-quotes">
    <p>原文摘录 · {data.contexts.length} 处</p>
    {data.contexts.map((context,i)=><Quote key={context.key} {...{context,from,to,state}}
      label={data.contexts.length>1?'定位第 '+(i+1)+' 处引用':'定位引用处'}/>)}
  </div>;
}

function DiscussionRow({lead,id,state,open,onToggle}:{lead:Discussion;id:string;state:unknown;open:boolean;onToggle:()=>void}){
  return <li>
    <Link className="article-reference-title" to={'/items/'+lead.article.id} state={state}>{lead.article.title}</Link>
    <Credit article={lead.article}/>
    {lead.kind==='mention'?<>
      <p>原文提及标题，未附链接</p>
      <blockquote dir="auto">{lead.before}<mark>{lead.title}</mark>{lead.after}</blockquote>
    </>:<>
      <div className="article-reference-row">
        <p>共同引用了 <Link to={'/items/'+lead.target.id} state={state}>{lead.target.title}</Link></p>
        <button type="button" aria-expanded={open} onClick={onToggle}>
          {open?'收起对照':'对照原文'}<span className="sr-only"> · {lead.article.title}</span>
        </button>
      </div>
      {open&&<>
        <Quote context={lead.here} from={id} to={lead.target.id} state={state} label="定位本文引文"/>
        <Quote context={lead.there} from={lead.article.id} to={lead.target.id} state={state} label="定位对方引文"/>
      </>}
    </>}
  </li>;
}

type ReturnPoint={group:Group;expanded:string|null;limit:number;href:string};

export function ArticleConnections({item,listReturn}:{item:ReaderItemDetail;listReturn:ListReturn}){
  const id=useId(),location=useLocation(),navigation=useNavigationType();
  const [group,setGroup]=useState<Group|null>(null),[expanded,setExpanded]=useState<string|null>(null);
  const [chronological,setChronological]=useState(false);
  const [unavailable,setUnavailable]=useState(false);
  const [limit,setLimit]=useState(6);
  const section=useRef<HTMLElement>(null);
  const state=listReturn?{returnToList:listReturn}:undefined;
  const refs=item.references;
  const {data,status}=useEvidence<{items:Discussion[]}>(group==='discussions'?'/api/site/items/'+item.id+'/discussions':null);
  const recommendations=data?item.related.filter(row=>!data.items.some(lead=>row.id===lead.article.id)):item.related;
  const rows=group&&group!=='discussions'?refs[group]:[];
  useEffect(()=>{
    if(!refs)return;
    const point:ReturnPoint|undefined=navigation==='POP'?window.history.state?.articleReturn:undefined;
    const [requested,...suffix]=location.hash.slice(1).split('.');
    const articleId=point?point.expanded:suffix.length?suffix.join('.'):undefined;
    const open=point?.group??(requested==='incoming'||requested==='outgoing'||requested==='discussions'?requested:null);
    if(!open){setGroup(null);return;}
    const index=open==='discussions'?-1:refs[open].findIndex(row=>row.id===articleId);
    const missing=open!=='discussions'&&articleId!=null&&index<0;
    setUnavailable(missing);
    setChronological(false);setGroup(open);setLimit(Math.max(point?.limit??6,index+1));
    if(open==='discussions')setExpanded(point?.expanded??null);
    else if(articleId===undefined)setExpanded(refs[open][0]?.id??null);
    else setExpanded(missing?null:articleId);
    const root=section.current!;
    // Remember only the controls, never a paragraph. Restoring a page fetches current evidence.
    const restore=()=>{
      let link:HTMLElement|null|undefined=root.querySelector('[data-group="'+open+'"]');
      if(!missing&&point)link=[...root.querySelectorAll('a')].find(a=>a.getAttribute('href')===point.href);
      else if(index>=0)link=root.querySelectorAll('li')[index]?.querySelector('button[aria-expanded="true"]');
      if(!link)return false;
      link.focus({preventScroll:true});link.scrollIntoView({block:'center',behavior:'instant'});return true;
    };
    const observer=new MutationObserver(()=>{if(restore()||root.querySelector('[role=alert]'))observer.disconnect();});
    if(!restore())observer.observe(root,{childList:true,subtree:true});
    const cancel=()=>observer.disconnect();
    window.addEventListener('pointerdown',cancel);window.addEventListener('keydown',cancel);
    return ()=>{cancel();window.removeEventListener('pointerdown',cancel);window.removeEventListener('keydown',cancel);};
  },[location.key,location.hash,navigation,refs]);
  return <>
    {refs&&<section ref={section} className="article-connections" aria-label="文章联系" tabIndex={-1}
      onClickCapture={event=>{
        const link=event.target instanceof Element&&event.target.closest('a');
        if(!link||!group||event.button||event.ctrlKey||event.shiftKey||event.altKey||event.metaKey)return;
        const point={group,expanded,limit,href:link.getAttribute('href')};
        history.replaceState({...history.state,articleReturn:point},'');
      }}>
      <div className="article-connection-controls">
        {(['outgoing','incoming','discussions'] as const).map(name=><button key={name} type="button" data-group={name}
          aria-expanded={group===name} aria-controls={id} onClick={()=>{
            setUnavailable(false);setChronological(false);setGroup(group===name?null:name);setLimit(6);
            setExpanded(name==='discussions'?null:refs[name][0]?.id??null);
          }}>
          {labels[name]}{name!=='discussions'&&<span>{refs[name].length}<span className="sr-only"> 篇</span></span>}
          <IconChevronDown size={14}/>
        </button>)}
      </div>
      <div id={id} hidden={!group}>
        {group==='discussions'?<>
          <p>按时间从新到旧，最多列出 10 篇有共同引用或明确提及本文标题的文章。</p>
          {status}
          {data&&!data.items.length&&<p>暂未找到这样的公开文章。</p>}
          <ol>{data?.items.map((lead,index)=>{
            const open=expanded===null?index===0:expanded===lead.article.id;
            return <DiscussionRow key={lead.article.id} lead={lead} id={item.id} state={state}
              open={open} onToggle={()=>setExpanded(open?'':lead.article.id)}/>;
          })}</ol>
        </>:group&&<>
          {unavailable?<p role="status">这条引用已更改或对应文章已不可见。</p>
            :!rows.length&&<p>{group==='outgoing'?'当前可读原文中没有指向其他站内文章的链接。':'暂未找到链接到本文的公开原文。'}</p>}
          <ol>{rows.slice(0,limit).map(article=>{
            const open=expanded===article.id;
            const mutual=refs[group==='outgoing'?'incoming':'outgoing'].some(entry=>entry.id===article.id);
            return <li key={article.id}>
              <div className="article-reference-row">
                <div>
                  <Link className="article-reference-title" to={'/items/'+article.id} state={state}>{article.title}</Link>
                  <Credit article={article}/>
                </div>
                <button type="button" aria-expanded={open} onClick={()=>{setUnavailable(false);setExpanded(open?null:article.id);}}>
                  {open?'收起引文':'查看引文'}<span className="sr-only"> · {article.title}</span>
                </button>
              </div>
              {mutual&&<p>相互引用</p>}
              {open&&<Contexts from={group==='outgoing'?item.id:article.id} to={group==='outgoing'?article.id:item.id} state={state}/>}
            </li>;
          })}</ol>
          {rows.length>limit&&<button type="button" onClick={()=>{
            setLimit(n=>n+6);
            requestAnimationFrame(()=>section.current?.querySelectorAll('li')[limit]?.querySelector('a')?.focus());
          }}>显示更多（余 {rows.length-limit} 篇）</button>}
        </>}
      </div>
    </section>}
    <RelatedArticles item={{...item,related:recommendations}} listReturn={listReturn} chronological={chronological}
      onToggle={()=>{setGroup(null);setChronological(value=>!value);}}/>
  </>;
}
