import {useLayoutEffect,useRef,useState} from "react";
import {Link} from "react-router";
import {ARTICLE_NAVIGATION} from "@agidawn/site";
import {ReaderPopover} from "../../components/ui/Popover";
import type {ReaderPageData} from "./reader.server";
import {useReaderQuery} from './useReaderQuery';

export function readerLink(query:Record<string,string>,changes:Record<string,string|null>){
  const next=new URLSearchParams(query);next.delete('page');
  for(const [key,value] of Object.entries(changes)){if(value)next.set(key,value);else next.delete(key);}
  return next.size?`/?${next}`:'/';
}

const navLink="flex min-h-10 items-center rounded-mark px-3 py-2 text-[13px] text-ink-3 hover:bg-bg-sunk hover:text-ink aria-[current=page]:bg-accent/10 aria-[current=page]:font-semibold aria-[current=page]:text-accent";
export function CategoryNavigation({categories,query,currentCategory=query.category??''}:Pick<ReaderPageData,'categories'|'query'>&{currentCategory?:string|null}){
  const target=useReaderQuery(query);
  const rank=(name:string)=>{const index=ARTICLE_NAVIGATION.categoryOrder.indexOf(name);return index<0?ARTICLE_NAVIGATION.categoryOrder.length:index;};
  const ordered=[...categories].sort((a,b)=>a.id==='uncategorized'?1:b.id==='uncategorized'?-1:rank(a.name)-rank(b.name));
  return <nav aria-label="文章类别" className="flex flex-col gap-0.5">
    {[{id:'',name:'全部类别'},...ordered].map(c=><Link key={c.id} state={{filterChange:true}} to={readerLink(target,{category:c.id})} aria-current={currentCategory===c.id?'page':undefined} className={navLink}>{c.name}</Link>)}
  </nav>;
}

export function ReaderNavigation({categories,topics,query}:Pick<ReaderPageData,'categories'|'topics'|'query'>){
  const target=useReaderQuery(query);
  const selected=topics.find(t=>t.slug===query.topic);
  const shortcuts=ARTICLE_NAVIGATION.topicShortcuts.flatMap(slug=>topics.filter(t=>t.slug===slug));
  const ranked=[...shortcuts,...topics.filter(t=>!shortcuts.includes(t))];
  const ordered=[...ranked.filter(t=>t.total>0),...ranked.filter(t=>t.total===0)];
  const container=useRef<HTMLDivElement>(null),measure=useRef<HTMLDivElement>(null),[visibleCount,setVisibleCount]=useState(0);
  const labels=ordered.map(t=>t.name).join('\0');
  useLayoutEffect(()=>{
    const update=()=>{
      const widths=Array.from(measure.current!.children,child=>child.getBoundingClientRect().width);
      // Reserve room for the overflow entry, including a selected long topic name.
      let used=(widths[0]??0)+180,count=0;
      for(const width of widths.slice(1)){if(used+20+width>container.current!.clientWidth)break;used+=20+width;count++;}
      setVisibleCount(count);
    };
    const observer=new ResizeObserver(update);observer.observe(container.current!);observer.observe(measure.current!);update();return()=>observer.disconnect();
  },[labels]);
  const visible=ordered.slice(0,visibleCount).filter(t=>t.total>0),extraSelected=selected&&!visible.includes(selected);
  const hasTopics=ordered.length>0||!!query.topic,hasCategories=categories.length>0||!!query.category;
  const allVisible=visible.length>=ordered.length;
  const filtered=!!(query.q||query.category||query.sourceId||query.from||query.to);
  const topicLinks=<nav aria-label="全部技术主题" className="grid grid-cols-2 gap-1">
    <Link className={`${navLink} lg:hidden`} state={{filterChange:true}} to={readerLink(target,{topic:null})} aria-current={!query.topic?'page':undefined}>全部主题</Link>
    {ordered.some(t=>t.total===0)&&<p className="col-span-2 px-3 py-2 text-xs text-ink-3">{filtered?'0 篇表示当前条件下没有匹配文章。“只看此主题”会移除其他筛选。':'0 篇的主题暂未收录文章。'}</p>}
    {ordered.map(t=>t.total===0?<div key={t.slug} className="flex flex-wrap items-center justify-between gap-x-2 px-3 py-2 text-[13px] text-ink-3">
      <span aria-current={query.topic===t.slug?'page':undefined}>{t.name} · 0 篇</span>
      {filtered&&<Link className="text-xs text-accent underline" aria-label={`只看此主题：${t.name}`} to={readerLink(query.limit?{limit:query.limit}:{},{topic:t.slug})}>只看此主题</Link>}
    </div>:<Link key={t.slug} className={`${navLink} justify-between gap-3${visible.includes(t)?' lg:hidden':''}`} to={readerLink(target,{topic:t.slug})} aria-label={t.name} aria-description={`共${t.total}篇文章`} aria-current={query.topic===t.slug?'page':undefined}><span>{t.name}</span><span aria-hidden="true" className="text-xs tabular-nums text-ink-4">{t.total}</span></Link>)}
  </nav>;
  const tab="flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 border-transparent py-2 text-[13px] text-ink-3 hover:text-accent aria-[current=page]:border-accent aria-[current=page]:font-semibold aria-[current=page]:text-accent";
  return <div ref={container} className={`reader-navigation relative mt-5 min-h-11 grid-cols-2 gap-4 border-b border-line lg:gap-5 ${hasCategories||hasTopics?'grid':'hidden'} ${hasTopics?'lg:flex':'lg:hidden'}`}>
    <div ref={measure} aria-hidden="true" className="pointer-events-none invisible absolute flex w-full gap-5 overflow-hidden font-semibold"><span className={tab}>全部主题</span>{ordered.map(t=><span key={t.slug} className={tab}>{t.name}</span>)}</div>
    {hasCategories&&<ReaderPopover label={`类别：${categories.find(c=>c.id===query.category)?.name??'全部类别'}`} className="min-w-0 lg:hidden" panelClassName="reader-mobile-options"><CategoryNavigation {...{categories,query}}/></ReaderPopover>}
    <nav aria-label="文章主题" className="-mb-px hidden min-w-0 gap-5 lg:flex">
      <Link className={tab} state={{filterChange:true}} to={readerLink(target,{topic:null})} aria-current={!query.topic?'page':undefined}>全部主题</Link>
      {visible.map(t=><Link key={t.slug} className={tab} to={readerLink(target,{topic:t.slug})} aria-current={query.topic===t.slug?'page':undefined}>{t.name}</Link>)}
    </nav>
    {hasTopics&&<ReaderPopover label={<><span className="lg:hidden">主题：{selected?.name??query.topic??'全部主题'}</span><span className="hidden max-w-40 truncate lg:block">{extraSelected?selected.name:'更多主题'}</span></>}
      className={`min-w-0 lg:relative lg:-mb-px lg:shrink-0${allVisible?' lg:hidden':''}`} panelClassName="reader-mobile-options reader-topic-options" active={!!extraSelected}>
      {topicLinks}
    </ReaderPopover>}
  </div>;
}
