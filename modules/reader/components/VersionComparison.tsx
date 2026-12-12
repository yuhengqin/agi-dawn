import {useEffect,useId,useRef,useState} from 'react';
import {fullDateTime} from '../../../apps/web/app/lib/format.ts';
import type {ChangedParagraph,ComparedSnapshot,SnapshotComparison,SnapshotSummary} from '../contracts.ts';
import {ownerRequest,OwnerRequestError} from '../client.ts';
import {withLibrarySearch} from '../library-navigation.ts';
import './version-comparison.css';

const snapshotUrl=(id:string,library:string)=>withLibrarySearch('/admin/reader/snapshots/'+encodeURIComponent(id),library);
const date=(value:string|null)=>value?fullDateTime(value):null;

function Paragraphs({lines,side,href}:{lines:ChangedParagraph[];side:'before'|'after';href:string}){
  const Tag=side==='before'?'del':'ins';
  return <div data-side={side}>
    {!!lines.length&&<strong>{side==='before'?'移除':'新增'}</strong>}
    {lines.map(({text,block,highlight:[start,end]},i)=><div key={i}>
      <p>{text.slice(0,start)}{start<end&&<Tag>{text.slice(start,end)}</Tag>}{text.slice(end)}</p>
      {block!==null&&<a href={href+'#research-block-'+block} target="_blank" rel="noreferrer"
        aria-label={'在'+(side==='before'?'较早':'较新')+'版本中定位第 '+(block+1)+' 段（新标签页）'}>定位原文</a>}
    </div>)}
  </div>;
}

function Details({data}:{data:SnapshotComparison}){
  const {before,after}=data;
  const metadata=[
    ['标题',before.title,after.title],['作者',before.author,after.author],
    ['来源',before.sourceName,after.sourceName],['原文地址',before.originalUrl,after.originalUrl],
    ['发布时间',date(before.publishedAt),date(after.publishedAt)],
    ['代码块',before.codeBlocks,after.codeBlocks],['图片',before.images,after.images],
    ['链接',before.links,after.links],['未保存图片',before.missingImages,after.missingImages],
  ].filter(([,left,right])=>left!==right);
  const changes=[
    data.linksChanged&&'链接目标或顺序有变化',
    data.imagesChanged&&'图片或保存状态有变化',
    data.issuesChanged&&'正文完整性提示有变化',
  ].filter(Boolean);
  return <>
    {metadata.length>0&&<dl>{metadata.map(([name,left,right])=><div key={name}>
      <dt>{name}</dt><dd>{left??'未提供'}<span aria-label="变为"> → </span>{right??'未提供'}</dd>
    </div>)}</dl>}
    {changes.length>0&&<p className="comparison-info">{changes.join('，')}。</p>}
    {before.characters>=300&&after.characters<before.characters/2&&<p className="comparison-warning">
      新版文字量不足原来的一半，请对照两版确认是否缺段。
    </p>}
    {data.skipped&&<p className="comparison-warning">部分长段落序列无法可靠对齐，统计仅含已对齐的部分。请打开两版核对全文。</p>}
    {data.truncated&&<p className="comparison-info">较长的内容只展示部分差异。可定位原文或打开对应版本查看全文。</p>}
  </>;
}

function VersionLink({snapshot,label,library}:{snapshot:ComparedSnapshot;label:string;library:string}){
  return <div>
    <a href={snapshotUrl(snapshot.id,library)} target="_blank" rel="noreferrer" aria-label={'打开'+label+'版本（新标签页）'}>打开{label}版本</a>
    <span>正文修订 {snapshot.bodyRevision} · {snapshot.characters.toLocaleString('zh-CN')} 字符</span>
    {(snapshot.quality==='partial'||snapshot.issues>0)&&<span>正文可能不完整</span>}
    {snapshot.missingImages>0&&<span>{snapshot.missingImages} 张图片尚未保存</span>}
  </div>;
}

function ComparisonResult({url,library}:{url:string;library:string}){
  const [data,setData]=useState<SnapshotComparison|null>(null),[error,setError]=useState(''),[attempt,retry]=useState(0);
  useEffect(()=>{
    const abort=new AbortController();
    ownerRequest<SnapshotComparison>(url,'GET',undefined,{signal:abort.signal})
      .then(result=>{if(!abort.signal.aborted)setData(result);})
      .catch(problem=>{
        if(!abort.signal.aborted)setError(problem instanceof OwnerRequestError&&problem.status===404
          ?'找不到所选版本，请刷新页面后重新选择。':'暂时无法对比这两个版本。');
      });
    return ()=>abort.abort();
  },[url,attempt]);
  if(error)return <p role="alert">{error} <button onClick={()=>{setError('');retry(value=>value+1);}}>重试</button></p>;
  if(!data)return <p role="status">正在对比原文…</p>;
  const {before,after,added,removed,htmlChanged,changes,skipped}=data;
  return <>
    <div className="comparison-grid comparison-links">
      <VersionLink snapshot={before} label="较早" library={library}/>
      <VersionLink snapshot={after} label="较新" library={library}/>
    </div>
    <p role="status">{added+removed||skipped?`${skipped?'已对齐部分中，':''}移除 ${removed} 段，新增 ${added} 段。${added&&removed?'改写的段落分别计入两边。':''}`:
      htmlChanged?'正文文字相同，排版或非文字内容有变化。':'正文内容相同。'}</p>
    <Details data={data}/>
    {changes.map((group,i)=><div className="comparison-grid comparison-group" key={i}>
      <Paragraphs lines={group.before} side="before" href={snapshotUrl(before.id,library)}/>
      <Paragraphs lines={group.after} side="after" href={snapshotUrl(after.id,library)}/>
    </div>)}
  </>;
}

export default function VersionComparison({versions,articleId,library}:{versions:SnapshotSummary[];articleId:string;library:string}){
  const [open,setOpen]=useState(false),[from,setFrom]=useState(1),[to,setTo]=useState(0);
  const id=useId(),root=useRef<HTMLDivElement>(null);
  const older=versions[from],newer=versions[to];
  useEffect(()=>{if(open)root.current?.scrollIntoView({block:'start',behavior:'instant'});},[open]);
  const choose=(label:string,older:boolean)=><div>
    <label htmlFor={id+(older?'-from':'-to')}>{label}</label>
    <select id={id+(older?'-from':'-to')} value={older?from:to} onChange={event=>(older?setFrom:setTo)(Number(event.target.value))}>
      {versions.map((version,index)=><option key={version.id} value={index} disabled={older?index<=to:index>=from}>
        第 {versions.length-index} 版 · {fullDateTime(version.createdAt)}
      </option>)}
    </select>
  </div>;
  const url=older&&newer?'/api/admin/reader/articles/'+encodeURIComponent(articleId)+'/compare?'+new URLSearchParams({from:older.id,to:newer.id}):null;
  return <div className="version-comparison" ref={root}>
    <div className="flex items-center justify-between gap-4">
      <h2 id="versions" className="text-xl font-semibold">归档版本</h2>
      {url&&<button type="button" aria-expanded={open} aria-controls={id} onClick={()=>setOpen(value=>!value)}>
        {open?'收起对比':'对比版本'}
      </button>}
    </div>
    <section id={id} hidden={!open} aria-label="原文版本对比">
      {open&&url&&<>
        <div className="comparison-grid">{choose('较早版本',true)}{choose('较新版本',false)}</div>
        <ComparisonResult key={url} url={url} library={library}/>
      </>}
    </section>
  </div>;
}
