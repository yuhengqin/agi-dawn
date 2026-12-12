import {useId} from 'react';
import {Link} from 'react-router';
import type {ReaderItemDetail,ReaderRelation,ReferenceArticle,RelatedArticle} from '@agidawn/contracts/site';
import {readerDate} from '../../lib/format';

function reason(relation?:ReaderRelation){
  switch(relation?.kind){
    case 'topic':return '共同主题 · '+relation.label;
    case 'tag':return '共同标签 · '+relation.label;
    case 'source':return '同一来源';
  }
}
type Entry=ReferenceArticle&{label?:string;readingMinutes?:number|null};
const date=(item:Entry)=>item.publishedAt??item.discoveredAt;
function summary(row:RelatedArticle):Entry{
  return {id:row.id,title:row.metadataTranslation?.title??row.title,source:row.source.name,label:reason(row.relation),
    publishedAt:row.publishedAt,discoveredAt:row.discoveredAt,readingMinutes:row.readingMinutes};
}

export function RelatedArticles({item,listReturn,chronological,onToggle}:{
  item:ReaderItemDetail;listReturn:{to:string;idx?:number}|null;chronological:boolean;onToggle:()=>void;
}){
  const id=useId();
  const items=item.related.map(summary);
  const {incoming=[],outgoing=[]}=item.references??{};
  const linked=new Set(outgoing.map(row=>row.id)),citedBy=new Set(incoming.map(row=>row.id));
  const timeline=new Set([...linked,...citedBy]).size+items.length>1;
  if(!timeline&&!items.length)return null;
  if(chronological){
    items.push({...summary(item),label:'正在阅读'});
    for(const entry of outgoing)items.push({...entry,label:citedBy.has(entry.id)?'相互引用':'本文引用'});
    for(const entry of incoming)if(!linked.has(entry.id))items.push({...entry,label:'引用本文'});
    items.sort((a,b)=>date(a).localeCompare(date(b)));
  }
  return <section className="article-related mt-6" aria-labelledby={id}>
    <div className="flex items-center justify-between gap-4">
      <h2 className="text-sm font-medium" id={id}>继续阅读</h2>
      {timeline&&<button type="button" className="article-tool-link text-sm" aria-pressed={chronological}
        onClick={onToggle}>按时间查看</button>}
    </div>
    {chronological&&<p className="mt-1 text-xs text-ink-3" role="status">从早到晚排列，缺少发布日期时按收录时间排序。</p>}
    <ol className="article-related-list mt-3" data-chronological={chronological}>
      {items.map(article=>{
        const current=article.id===item.id,{label,title}=article;
        const description=id+'-'+article.id;
        const content=<>
          <span className="article-related-title">{title}</span>
          <span id={description} className="article-related-meta mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {label&&<span className="article-related-reason">{label}</span>}
            <span>{article.source}</span>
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
