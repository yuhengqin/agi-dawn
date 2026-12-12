import {useId,useState} from 'react';
import {Link} from 'react-router';
import type {ReaderItemDetail,ReaderRelation,RelatedArticle} from '@agidawn/contracts/site';
import {readerDate} from '../../lib/format';

function reason(relation?:ReaderRelation){
  switch(relation?.kind){
    case 'references':return '本文引用';
    case 'referenced-by':return '引用本文';
    case 'mutual':return '相互引用';
    case 'topic':return '共同主题 · '+relation.label;
    case 'tag':return '共同标签 · '+relation.label;
    case 'source':return '同一来源';
  }
}
const date=(item:RelatedArticle)=>item.publishedAt??item.discoveredAt;

export function RelatedArticles({item,listReturn}:{item:ReaderItemDetail;listReturn:{to:string;idx?:number}|null}){
  const id=useId(),[chronological,setChronological]=useState(false);
  const items:RelatedArticle[]=chronological?[item,...item.related].sort((a,b)=>date(a).localeCompare(date(b))):item.related;
  return <section className="article-related mt-6" aria-labelledby={id}>
    <div className="flex items-center justify-between gap-4">
      <h2 className="text-sm font-medium" id={id}>继续阅读</h2>
      {item.related.length>1&&<button type="button" className="article-tool-link text-sm" aria-pressed={chronological}
        onClick={()=>setChronological(value=>!value)}>按时间查看</button>}
    </div>
    {chronological&&<p className="mt-1 text-xs text-ink-3" role="status">从早到晚排列，缺少发布日期时按收录时间排序。</p>}
    <ol className="article-related-list mt-3" data-chronological={chronological}>
      {items.map(article=>{
        const current=article.id===item.id,label=current?'正在阅读':reason(article.relation);
        const title=article.metadataTranslation?.title??article.title;
        const description=id+'-'+article.id;
        const content=<>
          <span className="article-related-title">{title}</span>
          <span id={description} className="article-related-meta mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {label&&<span className="article-related-reason">{label}</span>}
            <span>{article.source.name}</span>
            <time dateTime={date(article)}>{article.publishedAt?'':'收录于 '}{readerDate(date(article))}</time>
            {!!article.readingMinutes&&<span>约 {article.readingMinutes} 分钟</span>}
          </span>
        </>;
        return <li key={article.id} className="article-related-item">
          {current?<div aria-current="page" className="article-related-current">{content}</div>:
            <Link viewTransition to={'/items/'+article.id} state={listReturn?{returnToList:listReturn}:undefined}
              aria-label={title} aria-describedby={description} className="article-related-link">{content}</Link>}
        </li>;
      })}
    </ol>
  </section>;
}
