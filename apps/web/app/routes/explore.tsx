import {data,Link,useLoaderData} from "react-router";
import type {ReactNode} from 'react';
import {SITE} from "@agidawn/site";
import type {TopicSummary,TopicsResponse} from "@agidawn/contracts/site";
import type {Route} from "./+types/explore";
import {loadOr404} from "../lib/api.server";
import type {ReaderSource} from "../features/feed/reader.server";
import {PhoneBar} from "../components/shell/PhoneBar";
import {IconChevronRight} from "../components/icons";
import {fullDateTime,relativeTime} from "../lib/format";
import {pageMeta} from "../lib/seo";
export {readerHeaders as headers} from "../features/feed/reader.server";
export const handle={tab:"explore",name:"探索"};
export const meta=({loaderData}:Route.MetaArgs)=>pageMeta({title:SITE.exploreTitle,path:loaderData?.view==="sources"?"/explore?view=sources":"/explore",image:"/og/pages/explore.png"});
export async function loader({request}:Route.LoaderArgs){
  const view=new URL(request.url).searchParams.get("view")==="sources"?"sources":"topics";
  const [topics,sources]=await Promise.all([
    loadOr404<TopicsResponse>("/api/site/topics",{signal:request.signal}),
    loadOr404<{items:ReaderSource[]}>("/api/site/sources",{signal:request.signal}),
  ]);
  return data({view,topics:topics.topics,sources:sources.items},{headers:{"Cache-Control":"no-store"}});
}

const card="group flex h-full items-center gap-3 py-4 transition-colors active:bg-bg-sunk focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent lg:card lg:card-hover lg:items-stretch lg:px-5 lg:py-4";
function DirectoryEntry({to,label,children}:{to:string|null;label:string;children:ReactNode}){
  return to?<Link to={to} aria-labelledby={label} className={card}>{children}<IconChevronRight size={16} className="shrink-0 text-ink-4 lg:hidden"/></Link>
    :<div className="h-full py-4 lg:card lg:px-5">{children}</div>;
}
function UpdatedAt({at}:{at:string}){
  return <p className="mt-1.5"><time dateTime={at} title={fullDateTime(at)} suppressHydrationWarning>{relativeTime(at)}</time> 更新</p>;
}
function TopicCard({topic,showRecent}:{topic:TopicSummary;showRecent:boolean}){
  return <DirectoryEntry to={topic.total?`/?${new URLSearchParams({topic:topic.slug})}`:null} label={`topic-${topic.slug}`}>
    <article className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
      <h2 id={`topic-${topic.slug}`} className="text-[16px] font-semibold text-ink group-hover:text-accent">{topic.name}</h2>
      <p className="mt-1.5 line-clamp-2 flex-1 text-[13px] leading-relaxed text-ink-2">{topic.latest&&<span className="text-ink-3">最新文章 · </span>}{topic.latest?.title??topic.definition}</p>
      <footer className="mt-3 text-[12px] text-ink-3">
        <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">{topic.total>0&&<span className="text-accent">查看全部 {topic.total.toLocaleString("zh-CN")} 篇文章</span>}{showRecent&&<span>近 30 天 {topic.recent.toLocaleString("zh-CN")} 篇</span>}</div>
        {topic.latest?<UpdatedAt at={topic.latest.at}/>:<p className="mt-1.5">暂无文章</p>}
      </footer>
    </article>
  </DirectoryEntry>;
}
function SourceCard({source}:{source:ReaderSource}){
  const domain=source.url&&URL.canParse(source.url)?new URL(source.url).hostname.replace(/^www\./,""):"";
  return <DirectoryEntry to={source.articles?`/?${new URLSearchParams({sourceId:source.id})}`:null} label={`source-${source.id}`}>
    <article className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
      <h2 id={`source-${source.id}`} className="text-[16px] font-semibold text-ink group-hover:text-accent">{source.name}</h2>
      <p className="mt-1.5 line-clamp-2 flex-1 text-[13px] leading-relaxed text-ink-2">{source.description?.trim()||domain||(source.articles?"查看该来源的文章":"暂无文章")}</p>
      <footer className="mt-3 text-[12px] text-ink-3"><p>{source.articles.toLocaleString("zh-CN")} 篇已收录文章</p>
        {source.latestAt&&<UpdatedAt at={source.latestAt}/>}</footer>
    </article>
  </DirectoryEntry>;
}

export default function Explore(){
  const {view,topics,sources}=useLoaderData<typeof loader>(),bySource=view==="sources";
  const showRecent=topics.some(topic=>topic.recent>0);
  return <section className="pb-12"><PhoneBar title="探索"/>
    <header className="pt-5 lg:pt-0"><h1 data-page-title className="text-2xl font-semibold text-ink">{SITE.exploreTitle}</h1>
      <p className="mt-2 text-sm text-ink-3">按技术主题或内容来源发现文章，查看最新收录与更新。</p></header>
    <nav aria-label="探索方式" className="mt-6 flex gap-6 border-b border-line">
      {[{view:"topics",to:"/explore",name:"主题",count:topics.length},{view:"sources",to:"/explore?view=sources",name:"来源",count:sources.length}].map(option=><Link key={option.view} to={option.to} aria-current={view===option.view?"page":undefined}
        className="inline-flex min-h-11 items-center gap-2 border-b-2 border-transparent px-1 text-sm text-ink-3 aria-[current=page]:border-accent aria-[current=page]:font-semibold aria-[current=page]:text-accent focus-visible:outline-2 focus-visible:outline-accent">{option.name}<span aria-hidden="true" className="text-[12px]">{option.count}</span></Link>)}
    </nav>
    <h2 className="sr-only">{bySource?"来源目录":"技术主题"}</h2>
    {!(bySource?sources.length:topics.length)&&<p className="py-8 text-ink-3">{bySource?"尚未收录来源文章。":sources.some(s=>s.articles>0)?<>暂时没有已整理的主题。<Link className="text-accent underline" to="/explore?view=sources">按来源浏览</Link></>:"还没有收录文章。"}</p>}
    {!bySource&&!showRecent&&topics.some(topic=>topic.total>0)&&<p className="mt-4 text-sm text-ink-3">近 30 天各主题均无新增文章，仍可查看此前收录的内容。</p>}
    <ul className="mt-4 divide-y divide-line lg:grid lg:grid-cols-3 lg:gap-3 lg:divide-y-0 xl:grid-cols-4">{bySource?sources.map(source=><li className="min-w-0" key={source.id}><SourceCard source={source}/></li>):topics.map(topic=><li className="min-w-0" key={topic.slug}><TopicCard topic={topic} showRecent={showRecent}/></li>)}</ul>
  </section>;
}
