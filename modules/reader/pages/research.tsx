import {StatusBar} from "../../../apps/web/app/components/ui/StatusBar.tsx";
import {toast} from "../../../apps/web/app/components/ui/Toast.tsx";
import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {Link,useLoaderData,type LoaderFunctionArgs} from 'react-router';
import {SITE} from '@agidawn/site';
import {adminGet} from '../../../apps/web/app/lib/admin.server.ts';
import {readerDate} from '../../../apps/web/app/lib/format.ts';
import {IconArrowUpRight,IconBookmark,IconSearch} from '../../../apps/web/app/components/icons.tsx';
import {researchFields,type ResearchHome,type ResearchHit,type ResearchScope} from '../contracts.ts';
import {useResearch} from '../components/useResearch.ts';
import {asRef,evidencePath,refKey} from '../research-links.ts';
import NoteMarkdown from '../components/NoteMarkdown.tsx';
import {onDownloadDeparture} from '../components/download-departure.ts';
import {ownerDownload} from '../client.ts';
import ResearchAnswer from '../components/ResearchAnswer.tsx';
import ResearchProgress from '../components/ResearchProgress.tsx';
import '../components/research.css';

export const headers=()=>({'Cache-Control':'no-store'});
export const meta=()=>[{title:`书库研究 · ${SITE.name} 后台`}];
export const shouldRevalidate=()=>true;
export async function loader({request}:LoaderFunctionArgs){
  const article=new URL(request.url).searchParams.get('article');
  const home=await adminGet<ResearchHome>(request,'/api/admin/reader/research'+(article?'?'+new URLSearchParams({article}):''));
  return {home,article};
}
type Desk=ReturnType<typeof useResearch>;
const scopes={all:'整个书库',articles:'文章与译文',notes:'划线与笔记'};

function Evidence({hit,desk,number,children}:{hit:ResearchHit;desk:Desk;number?:number;children?:ReactNode}){
  const topic=desk.workspace?.question,ref=asRef(hit);
  const pinned=topic?.pins.some(pin=>refKey(pin)===refKey(ref));
  const date=hit.publishedAt??hit.discoveredAt;
  return <article className="research-hit" tabIndex={-1} id={number?'evidence-'+number:undefined}>
    <div className="research-info">
      <span>{researchFields[hit.field]}</span>
      <span>{hit.source}{hit.author?' · '+hit.author:''}</span>
      <time dateTime={date}>{hit.publishedAt?'':'收录于 '}{readerDate(date)}</time>
    </div>
    <h3><a href={evidencePath(hit)} target="_blank" rel="noreferrer">
      {number&&<span className="research-order">[{number}] </span>}{hit.title} <IconArrowUpRight size={15}/>
      <span className="sr-only">（新标签页打开出处）</span>
    </a></h3>
    <blockquote>{hit.text}</blockquote>
    <div className="research-actions">
      {children}
      {topic&&<button type="button" disabled={desk.pending||desk.uncertain} aria-pressed={pinned}
        onClick={()=>void desk.update({pins:pinned?topic.pins.filter(pin=>refKey(pin)!==refKey(ref)):[...topic.pins,ref]})}>
        <IconBookmark size={15} filled={pinned}/>{pinned?'移出专题':'收进专题'}
      </button>}
      <button type="button" disabled={desk.opening} onClick={()=>desk.similar(hit.text,hit.articleId)}>查找相近段落</button>
    </div>
  </article>;
}

function Materials({items,desk,question,enabled}:{
  items:{hit:ResearchHit;number:number}[];desk:Desk;question:string;enabled:boolean;
}){
  const render=({hit,number}:typeof items[number],selector?:ReactNode)=>
    <Evidence key={refKey(hit)} hit={hit} desk={desk} number={number}>{selector}</Evidence>;
  if(!enabled||!items.length)return <>{items.map(item=>render(item))}</>;
  const identity=JSON.stringify([question,items.map(({hit,number})=>number+':'+refKey(hit)).sort()]);
  return <ResearchAnswer key={identity} identity={identity} source={desk.tab==="pins"?"pins."+desk.workspace?.question.id:desk.tab} items={items} question={question}>{render}</ResearchAnswer>;
}

function ExportTopic({id,disabled}:{id:string;disabled:boolean}){
  const active=useRef<AbortController|null>(null),url=useRef<string|null>(null);
  const [pending,setPending]=useState(false),[failed,setFailed]=useState(false);
  useLayoutEffect(()=>{
    const cancel=()=>{
      active.current?.abort();active.current=null;
      if(url.current)URL.revokeObjectURL(url.current);
      url.current=null;setPending(false);
    };
    const detach=onDownloadDeparture(cancel,()=>{});
    return ()=>{detach();cancel();};
  },[id]);
  const download=async()=>{
    if(active.current)return;
    const abort=active.current=new AbortController();
    setPending(true);setFailed(false);
    try{
      const file=await ownerDownload('/api/admin/reader/questions/'+id+'/notes.md','GET',undefined,{signal:abort.signal});
      if(abort.signal.aborted)return;
      if(url.current)URL.revokeObjectURL(url.current);
      url.current=URL.createObjectURL(file);
      const link=document.createElement('a');
      link.href=url.current;link.download='research-'+id+'.md';link.click();
      toast('专题已生成，开始下载');
    }catch{if(!abort.signal.aborted)setFailed(true);}
    finally{if(!abort.signal.aborted){active.current=null;setPending(false);}}
  };
  return <>
    <button type="button" disabled={disabled||pending} onClick={()=>void download()}>{pending?'导出中…':'导出已存内容'}</button>
    {failed&&<StatusBar error>未能导出专题，草稿已保留。 <button type="button" disabled={disabled||pending} onClick={download}>重试导出</button></StatusBar>}
  </>;
}

function Notebook({desk}:{desk:Desk}){
  const [preview,setPreview]=useState(false);
  const {workspace,pending,uncertain}=desk,topic=workspace?.question;
  const disabled=pending||uncertain;
  return <aside className="research-book" aria-label="研究专题">
    {topic&&workspace&&<section className="research-current" aria-label="当前专题">
      <div className="research-row">
        <h2>当前专题</h2><button type="button" disabled={pending} onClick={desk.close}>关闭专题</button>
      </div>
      <h3>{topic.question}</h3>
      <button type="button" disabled={pending} onClick={desk.searchTopic}>用专题问题检索</button>
      <div className="research-actions">
        <button type="button" disabled={disabled} onClick={()=>void desk.update({tracking:!topic.tracking})}>{topic.tracking?'暂停跟踪':'恢复跟踪'}</button>
        <button type="button" disabled={pending} onClick={()=>void desk.reload()}>重新载入</button>
      </div>
      <div className="research-row">
        <label htmlFor="topic-memo">专题笔记</label>
        <button type="button" onClick={()=>setPreview(!preview)}>{preview?'继续编辑':'预览'}</button>
      </div>
      {preview?<div className="research-preview">{desk.draft?<NoteMarkdown text={desk.draft}/>:<p>还没有笔记。</p>}</div>:
        <textarea id="topic-memo" rows={6} maxLength={20000} readOnly={pending} placeholder="记下结论、分歧或要继续查证的事…" value={desk.draft}
          onChange={event=>desk.editMemo(event.target.value)}/>}
      {desk.review&&<div className="research-compare"><h4>已保存的版本</h4><p>{topic.memo||'暂无内容'}</p><p>编辑区已保留草稿，请核对后再保存。</p></div>}
      <div className="research-row">
        <button type="button" className="research-secondary" disabled={disabled||!desk.dirty} onClick={()=>void desk.update({memo:desk.draft})}>保存专题笔记</button>
        <ExportTopic id={topic.id} disabled={disabled}/>
      </div>
    </section>}
    {desk.problem&&<StatusBar error>{desk.problem}
      <button type="button" disabled={pending} onClick={()=>void desk.reload()}>重新载入核对</button></StatusBar>}
    {desk.notice&&<p role="status" className="research-notice">{desk.notice}</p>}
    <div className="research-row"><h2>我的问题</h2>
      <button type="button" onClick={()=>void desk.reloadList()} disabled={pending}>刷新列表</button>
    </div>
    {desk.listStatus&&<p role="status" className="research-notice">{desk.listStatus}</p>}
    {desk.listError&&<StatusBar error>{desk.listError}</StatusBar>}
    {desk.questions.length?<ul>{desk.questions.map(item=><li key={item.id}>
      <button className="research-topic" type="button" aria-current={topic?.id===item.id?'true':undefined}
        disabled={pending} onClick={()=>void desk.open(item.id)}>
        {item.question}
        <span>{item.tracking?'跟踪中':'已暂停'} · {item.pinCount} 段材料{item.unread>0&&<strong> · {item.unread} 条新线索</strong>}</span>
      </button>
    </li>)}</ul>:<p className="research-hint">保存想持续研究的问题，书库会把新发现的相关段落放进专题。</p>}
  </aside>;
}

function DeskPage({home,article}:{home:ResearchHome;article:string|null}){
  const desk=useResearch(home,article),{workspace,result}=desk;
  const {sort,setSort}=desk;
  const topic=workspace?.question;
  const tab=desk.tab;
  const matching=desk.questions.find(item=>item.question===desk.input.trim());
  const items=result?.items.map((hit,i)=>({hit,number:i+1}))??[];
  if(sort==='date')items.sort((a,b)=>(a.hit.publishedAt??a.hit.discoveredAt).localeCompare(b.hit.publishedAt??b.hit.discoveredAt));
  return <section className="research-page">
    <header className="research-row">
      <h1 className="text-2xl font-semibold">书库研究</h1>
      <Link to="/admin/reader">返回私人书库</Link>
    </header>
    <div className="research-grid">
      <div className="min-w-0">
        <form role="search" aria-label="研究书库" onSubmit={event=>{event.preventDefault();void desk.find();}}>
          <fieldset className="research-search" disabled={desk.opening}>
            <IconSearch size={20}/>
            <input type="search" aria-label="研究问题" maxLength={300} value={desk.input}
              onChange={event=>desk.editInput(event.target.value)} placeholder="用一句话描述你想找的内容"/>
            <select aria-label="检索范围" value={desk.scope} onChange={event=>desk.setScope(event.target.value as ResearchScope)}>
              {Object.entries(scopes).map(([key,label])=><option key={key} value={key}>{label}</option>)}
            </select>
            <button type="submit" className="research-primary">检索</button>
          </fieldset>
          <div className="research-row research-tools">
            <p>{desk.opening?'正在打开专题…':desk.exclude?'查找关联文章 · 已排除原文章':home.local?'在本机检索中英文材料':'按关键词和常用中英术语检索'} · 仅自己可见</p>
            {matching?matching.id!==topic?.id&&<button type="button" disabled={desk.pending} onClick={()=>void desk.open(matching.id)}>打开已存专题</button>:
              <button type="button" disabled={desk.pending||desk.input.trim().length<2} onClick={()=>void desk.create()}>
                <IconBookmark size={15}/>保存为专题</button>}
          </div>
        </form>
        {workspace&&topic&&<nav className="research-switch" aria-label="专题材料">
          <button type="button" aria-pressed={tab==='results'} onClick={()=>result||desk.searching?desk.setTab('results'):desk.input.trim()?void desk.find():desk.searchTopic()}>检索结果</button>
          <button type="button" aria-pressed={tab==='pins'} onClick={()=>desk.setTab('pins')}>已收录 {topic.pins.length}</button>
          <button type="button" aria-pressed={tab==='inbox'} onClick={()=>desk.setTab('inbox')}>新线索 {topic.unread}</button>
          <button type="button" aria-pressed={tab==='progress'} onClick={()=>desk.setTab('progress')}>对照线索</button>
        </nav>}
        {tab==='progress'&&topic&&<ResearchProgress key={topic.id+':'+topic.version} id={topic.id} disabled={desk.pending||desk.uncertain}/>}
        {tab==='results'&&desk.error&&<p role="alert" className="research-problem">{desk.error} <button type="button" onClick={()=>void desk.find()}>重试检索</button></p>}
        {tab==='results'&&desk.searching&&<p role="status" className="research-hint">正在检索书库…</p>}
        {tab==='pins'&&workspace&&<section>
          {!workspace.pinned.length&&<p className="research-hint">还没有收录材料。可以检索书库，把有用的段落收进这个专题。</p>}
          <Materials items={workspace.pinned.flatMap((hit,i)=>hit?[{hit,number:i+1}]:[])}
            desk={desk} question={workspace.question.question} enabled={home.answers}/>
          {workspace.pinned.map((hit,i)=>hit?null:
            <p key={i} className="research-hint">这条材料已更新或不可用，请重新检索核对。
              <button type="button" disabled={desk.pending||desk.uncertain} onClick={()=>void desk.update({pins:workspace.question.pins.filter((_,at)=>at!==i)})}>移出专题</button>
            </p>)}
        </section>}
        {tab==='inbox'&&workspace&&<section>
          {workspace.inbox.length?<div className="research-row"><h2>新发现的相关段落</h2>
            <button type="button" disabled={desk.pending||desk.uncertain}
              onClick={()=>void desk.update({read:workspace.inbox.map(hit=>hit.key.split(':')[1]!)})}>将这 {workspace.inbox.length} 条标为已阅</button>
          </div>:<p className="research-hint">没有待阅线索。</p>}
          {workspace.inbox.map(hit=><Evidence key={refKey(hit)} desk={desk} hit={hit}/>)}
        </section>}
        {tab==='results'&&result&&<section aria-label="检索结果">
          <div className="research-row research-summary">
            <h2 role="status">{scopes[result.scope]} · {items.length?'显示 '+items.length+' 条材料':'没有找到相关材料'}</h2>
            {!!items.length&&<select aria-label="材料排序" value={sort} onChange={event=>setSort(event.target.value as typeof sort)}>
              <option value="rank">按相关性</option><option value="date">按文章时间从早到晚</option>
            </select>}
          </div>
          {(result.question!==desk.input.trim()||result.scope!==desk.scope)&&<p className="research-hint">当前结果来自“{result.question}”。修改后请重新检索。</p>}
          {result.model==='failed'&&<p role="alert" className="research-problem">本地模型暂时不可用，本次只匹配文字与术语。</p>}
          {result.model==='local'&&result.indexed<result.total&&<p className="research-hint">已为 {result.indexed} / {result.total} 段材料建立语义索引，其余段落暂按文字检索。</p>}
          {!items.length&&<p className="research-hint">试试更短的描述、原文术语或“整个书库”。</p>}
          <Materials items={items} desk={desk} question={result.question} enabled={home.answers&&result.question===desk.input.trim()}/>
        </section>}
        {!topic&&!result&&!desk.searching&&<section className="research-recent"><h2>最近收录</h2>
          {!home.recent.length&&<p className="research-hint">书库暂时没有文章。收录后就可以在这里查找相关材料。</p>}
          <ul>{home.recent.map(item=><li key={item.articleId}>
            <div><h3><a href={'/admin/reader/articles/'+item.articleId} target="_blank" rel="noreferrer">{item.title}</a></h3>
              <p className="research-info">{item.source} · {readerDate(item.discoveredAt)}</p></div>
            <button type="button" disabled={desk.opening} onClick={()=>desk.similar(item.title,item.articleId)}>找关联文章</button>
          </li>)}</ul>
        </section>}
      </div>
      <Notebook key={topic?.id} desk={desk}/>
    </div>
  </section>;
}
export default function ResearchPage(){
  const data=useLoaderData<typeof loader>();
  return <DeskPage key={data.article} {...data}/>;
}
