import {useId,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {Link,useLocation,useNavigationType} from 'react-router';
import type {ReaderItemDetail,ReferenceArticle} from '@agidawn/contracts/site';
import {readerDate} from '../../lib/format';
import {IconChevronDown} from '../../components/icons';

type ListReturn={to:string;idx?:number}|null;
type Entry=ReferenceArticle&{label?:string;readingMinutes?:number|null};
const date=(item:Entry)=>item.publishedAt??item.discoveredAt;

function ArticleLink({article,listReturn,read,current=false}:{
  article:Entry;listReturn:ListReturn;read?:boolean;current?:boolean;
}){
  const description=useId();
  const content=<>
    <span className="article-related-title">{article.title}</span>
    <span id={description} className="article-related-meta mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {article.label&&<span>{article.label}</span>}
      <span>{article.source}</span>
      <time dateTime={date(article)}>{article.publishedAt?'':'收录于 '}{readerDate(date(article))}</time>
      {!!article.readingMinutes&&<span>约 {article.readingMinutes} 分钟</span>}
      {read&&<span>已读</span>}
    </span>
  </>;
  return current?<div aria-current="page" className="article-related-current">{content}</div>:
    <Link to={'/items/'+article.id} state={listReturn?{returnToList:listReturn}:undefined}
      aria-label={article.title} aria-describedby={description} className="article-related-link">{content}</Link>;
}

export function Timeline({item,listReturn}:{item:ReaderItemDetail;listReturn:ListReturn}){
  const entries=new Map<string,Entry>(item.related.map(row=>[row.id,row]));
  const {outgoing,incoming}=item.references;
  const citedBy=new Set(incoming.map(row=>row.id));
  for(const row of incoming)entries.set(row.id,{...entries.get(row.id),...row,label:'引用本文'});
  for(const row of outgoing)entries.set(row.id,{...entries.get(row.id),...row,label:citedBy.has(row.id)?'相互引用':'本文引用'});
  entries.set(item.id,{id:item.id,title:item.metadataTranslation?.title??item.title,source:item.source.name,
    publishedAt:item.publishedAt,discoveredAt:item.discoveredAt,readingMinutes:item.readingMinutes,label:'正在阅读'});
  const items=[...entries.values()].sort((a,b)=>date(a).localeCompare(date(b)));
  return <section aria-label="关联时间线">
    <p>本文、引用和推荐从早到晚排列，缺少发布日期时按收录时间排序。</p>
    <ol className="article-timeline">{items.map(article=><li key={article.id}>
      <ArticleLink article={article} listReturn={listReturn} current={article.id===item.id}/>
    </li>)}</ol>
  </section>;
}

type ReturnPoint={more:boolean;expanded:string|null;href:string;top:number};
type Props={item:ReaderItemDetail;listReturn:ListReturn;read:string[]|null|undefined;quotes:(id:string)=>ReactNode};

export function RelatedArticles({item,listReturn,read,quotes}:Props){
  const section=useRef<HTMLElement>(null),location=useLocation(),navigation=useNavigationType();
  const id=useId(),[more,setMore]=useState(false),[expanded,setExpanded]=useState<string|null>(null);
  const [fixed,setFixed]=useState<string[]|null>(null);
  const [returning,setReturning]=useState<ReturnPoint|null>(null);
  const [timedOut,setTimedOut]=useState(false);
  const waiting=!!returning&&read===undefined&&!timedOut;
  const readIds=new Set(read);
  const rows=item.related.slice(0,10);
  if(fixed&&read!==null)rows.sort((a,b)=>fixed.indexOf(a.id)-fixed.indexOf(b.id));
  else if(readIds.size)rows.sort((a,b)=>a.rankGroup-b.rankGroup||Number(readIds.has(a.id))-Number(readIds.has(b.id)));
  const freeze=()=>{if(!fixed&&!waiting)setFixed(rows.map(row=>row.id));};
  const direct=new Set([...item.references.outgoing,...item.references.incoming].map(row=>row.id));
  const visible=more?rows:rows.slice(0,5);

  useLayoutEffect(()=>{if(read===null)setFixed(null);},[read]);
  useLayoutEffect(()=>{
    const point:ReturnPoint|undefined=navigation==='POP'?history.state?.recommendationReturn:undefined;
    setReturning(point??null);setTimedOut(false);
    if(!point)return;
    setFixed(null);setMore(point.more);setExpanded(point.expanded);
    // Never store a private order in history. Give the current session a chance to
    // resolve before focusing the returned row, with a bounded public fallback.
    const timeout=setTimeout(()=>setTimedOut(true),1200);
    return ()=>clearTimeout(timeout);
  },[location.key,navigation]);
  useLayoutEffect(()=>{
    if(!returning)return;
    const cancel=()=>setReturning(null);
    window.addEventListener('pointerdown',cancel);window.addEventListener('keydown',cancel);window.addEventListener('wheel',cancel);
    return ()=>{window.removeEventListener('pointerdown',cancel);window.removeEventListener('keydown',cancel);window.removeEventListener('wheel',cancel);};
  },[returning]);
  useLayoutEffect(()=>{
    if(!returning||waiting)return;
    const point=returning;
    const root=section.current!;
    const restore=()=>{
      const link=[...root.querySelectorAll('a')].find(anchor=>anchor.getAttribute('href')===point.href);
      if(!link)return false;
      link.focus({preventScroll:true});
      window.scrollBy({top:link.getBoundingClientRect().top-point.top,behavior:'instant'});
      setReturning(null);
      return true;
    };
    const observer=new MutationObserver(()=>{if(restore())observer.disconnect();});
    if(!restore())observer.observe(root,{subtree:true,childList:true});
    return ()=>observer.disconnect();
  },[returning,waiting]);

  function toggleMore(){
    setMore(!more);
    if(more){if(!rows.slice(0,5).some(row=>row.id===expanded))setExpanded(null);}
    else requestAnimationFrame(()=>section.current?.querySelectorAll('li')[5]?.querySelector('a')?.focus());
  }
  return <section id="recommendations" ref={section} className="article-recommendations" aria-label="推荐阅读" onPointerEnter={freeze} onFocusCapture={freeze}
    onClickCapture={event=>{
      const link=event.target instanceof Element&&event.target.closest('a');
      if(!link||event.button||event.metaKey||event.shiftKey||event.altKey||event.ctrlKey)return;
      const point={more,expanded,href:link.getAttribute('href'),top:link.getBoundingClientRect().top};
      history.replaceState({...history.state,articleReturn:null,timelineReturn:false,recommendationReturn:point},'');
    }}>
    <h2>推荐阅读</h2>
    {waiting&&<span role="status" className="absolute text-sm text-ink-3">正在恢复阅读位置…</span>}
    <ol id={id} style={waiting?{visibility:'hidden'}:undefined}>{visible.map(article=>{
      const open=expanded===article.id;
      return <li key={article.id}>
        <div className="article-reference-row">
          <ArticleLink article={article} read={readIds.has(article.id)} listReturn={listReturn}/>
          {direct.has(article.id)&&<button type="button" aria-expanded={open} onClick={()=>setExpanded(open?null:article.id)}>
            {open?'收起引文':'查看引文'}<span className="sr-only"> · {article.title}</span>
          </button>}
        </div>
        {open&&quotes(article.id)}
      </li>;
    })}</ol>
    {rows.length>5&&<button type="button" className="article-more" aria-expanded={more} aria-controls={id} onClick={toggleMore}>
      {more?'收起推荐':'更多推荐（'+(rows.length-5)+'）'}<IconChevronDown size={15}/>
    </button>}
  </section>;
}
