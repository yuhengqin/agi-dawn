import {useEffect} from "react";
import {SITE} from "@agidawn/site";
import {Link,useLoaderData,useLocation,type LoaderFunctionArgs,type ShouldRevalidateFunction} from "react-router";
import {adminGet} from "../../../apps/web/app/lib/admin.server.ts";
import {CategoryCatalog,categoryCatalogPath,type Category} from "../components/CategoryCatalog.tsx";
import {TopicCatalog,topicCatalogPath} from "../components/TopicCatalog.tsx";
import {useTaxonomyDraftGuard} from "../components/TaxonomyForms.ts";
import type {ManagedTopic} from "../contracts.ts";

export const headers=()=>({"Cache-Control":"no-store"});
export const meta=()=>[{title:`分类与主题 · ${SITE.name} 后台`}];
// Returning to the top of the page via browser history can clear the hash.
export const shouldRevalidate:ShouldRevalidateFunction=({currentUrl,nextUrl})=>
  currentUrl.pathname!==nextUrl.pathname||currentUrl.search!==nextUrl.search||currentUrl.hash===nextUrl.hash;
export async function loader({request}:LoaderFunctionArgs){
  const [categories,topics]=await Promise.all([
    adminGet<{items:Category[]}>(request,categoryCatalogPath),
    adminGet<{items:ManagedTopic[]}>(request,topicCatalogPath),
  ]);
  return {categories:categories.items,topics:topics.items};
}

export default function TaxonomyPage(){
  const {categories,topics}=useLoaderData<typeof loader>(),track=useTaxonomyDraftGuard();
  const {hash,key}=useLocation();
  useEffect(()=>{
    if(hash==="#categories"||hash==="#topics")document.getElementById(hash.slice(1))?.focus({preventScroll:true});
  },[hash,key]);
  return <div className="mx-auto max-w-[1320px] space-y-5 px-6 pb-16 lg:px-8">
    <header className="sticky top-0 z-10 flex flex-wrap items-center gap-5 border-b border-line bg-bg py-4">
      <h1 className="text-2xl font-semibold">分类与主题管理</h1>
      <nav aria-label="管理区块" className="flex flex-wrap gap-2">
        <Link to="#categories" aria-current={hash!=="#topics"?"location":undefined} className="inline-flex min-h-9 items-center rounded-control px-4 text-sm text-accent aria-[current=location]:bg-ink aria-[current=location]:text-bg">分类</Link>
        <Link to="#topics" aria-current={hash==="#topics"?"location":undefined} className="inline-flex min-h-9 items-center rounded-control px-4 text-sm text-accent aria-[current=location]:bg-ink aria-[current=location]:text-bg">主题</Link>
      </nav>
    </header>
    <CategoryCatalog categories={categories} track={track}/>
    <TopicCatalog topics={topics} track={track}/>
  </div>;
}
