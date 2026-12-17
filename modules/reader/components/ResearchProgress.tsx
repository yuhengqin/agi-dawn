import {StatusBar} from "../../../apps/web/app/components/ui/StatusBar.tsx";
import {toast} from "../../../apps/web/app/components/ui/Toast.tsx";
import {useLayoutEffect,useRef,useState} from 'react';
import {useOutletContext} from 'react-router';
import {readerDate} from '../../../apps/web/app/lib/format.ts';
import {IconArrowUpRight} from '../../../apps/web/app/components/icons.tsx';
import {ownerDownload,ownerRequest,OwnerRequestError} from '../client.ts';
import {researchFields,type ResearchMaterial,type ResearchProgress as Progress} from '../contracts.ts';
import {onDownloadDeparture} from './download-departure.ts';

const groups={incoming:'新线索',pinned:'已收录',seen:'最近已阅'} as const;
function locate(number:number){
  const target=document.getElementById('progress-'+number);
  target?.focus({preventScroll:true});
  target?.scrollIntoView({block:'center',behavior:'instant'});
}

export default function ResearchProgress({id,disabled}:{id:string;disabled:boolean}){
  const path='/api/admin/reader/questions/'+id+'/progress';
  const [report,setReport]=useState<Progress|null>(null);
  const [chosen,setChosen]=useState<number[]>([]);
  const {sessionViews}=useOutletContext<{sessionViews:Map<string,unknown>}>();
  const selectionKey="reader.progress."+id;
  useLayoutEffect(()=>{
    if(report)sessionViews.set(selectionKey,{fingerprint:report.fingerprint,chosen});
  },[report,chosen,sessionViews,selectionKey]);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState<'load'|'download'|null>('load');
  const active=useRef<AbortController|null>(null),url=useRef<string|null>(null);

  function cancel(){
    active.current?.abort();active.current=null;
    if(url.current)URL.revokeObjectURL(url.current);
    url.current=null;
  }
  async function load(){
    cancel();
    const abort=active.current=new AbortController();
    setBusy('load');setError('');setReport(null);setChosen([]);
    try{
      const data=await ownerRequest<Progress>(path,'GET',undefined,{signal:abort.signal});
      if(abort.signal.aborted)return;
      setReport(data);
      const prior=sessionViews.get(selectionKey) as {fingerprint:string;chosen:number[]}|undefined;
      setChosen(prior?.fingerprint===data.fingerprint?prior.chosen:data.materials.filter(m=>!m.sameAs&&m.group!=='seen').map(m=>m.number));
    }catch{
      if(!abort.signal.aborted)setError('未能读取研究材料，请刷新重试。');
    }finally{if(!abort.signal.aborted){active.current=null;setBusy(null);}}
  }
  useLayoutEffect(()=>{
    const detach=onDownloadDeparture(()=>{cancel();setBusy(null);},()=>{});
    void load();
    return ()=>{detach();cancel();};
  },[path]);

  async function download(){
    if(!report||active.current||!chosen.length)return;
    cancel();
    const abort=active.current=new AbortController();
    setBusy('download');setError('');
    try{
      const file=await ownerDownload(path,'POST',{fingerprint:report.fingerprint,numbers:chosen},{signal:abort.signal});
      if(abort.signal.aborted)return;
      url.current=URL.createObjectURL(file);
      const link=document.createElement('a');
      link.href=url.current;link.download='research-materials.json';link.click();
      toast('研究材料已生成，开始下载');
    }catch(err){
      if(abort.signal.aborted)return;
      if(err instanceof OwnerRequestError&&err.status===409){
        sessionViews.delete(selectionKey);
        setReport(null);setChosen([]);
        setError('专题材料已经变化。本次没有下载，请刷新材料后重新选择。');
      }else setError('未能下载研究材料，已保留选择，请重试。');
    }finally{if(!abort.signal.aborted){active.current=null;setBusy(null);}}
  }

  const materials=report?.materials??[];
  const incoming=materials.filter(m=>m.group==='incoming');
  const repeated=incoming.filter(m=>m.sameAs!==null);
  const available=materials.length>0;
  const locked=disabled||!!busy;
  function item(m:ResearchMaterial){
    const included=chosen.includes(m.number);
    return <article key={m.number} id={'progress-'+m.number} tabIndex={-1} className="research-hit">
      <div className="research-info">
        <span>{researchFields[m.field]}</span>
        <span>{m.source}{m.author?' · '+m.author:''}</span>
        <time dateTime={m.publishedAt??m.discoveredAt}>{m.publishedAt?'':'收录于 '}{readerDate(m.publishedAt??m.discoveredAt)}</time>
      </div>
      <h3><a href={m.path} target="_blank" rel="noreferrer">
        <span className="research-order">[{m.number}] </span>{m.title} <IconArrowUpRight size={15}/>
        <span className="sr-only">（新标签页打开出处）</span>
      </a></h3>
      <blockquote>{m.quote}</blockquote>
      <div className="research-actions">
        <label className="research-pick">
          <input type="checkbox" checked={included} disabled={locked} aria-label={'选用摘录 '+m.number}
            onChange={()=>setChosen(list=>included?list.filter(n=>n!==m.number):[...list,m.number])}/>纳入研究
        </label>
        {m.sameAs!==null&&<button type="button" onClick={()=>locate(m.sameAs!)}>与 [{m.sameAs}] 摘录相同</button>}
      </div>
    </article>;
  }
  return <section aria-label="对照线索">
    <div className="research-row">
      <h2>对照新旧材料</h2>
      <button type="button" disabled={disabled||!!busy} onClick={()=>void load()}>刷新材料</button>
    </div>
    {busy&&<StatusBar>{busy==='load'?'正在核对专题材料…':'正在核对并打包所选材料…'}</StatusBar>}
    {error&&<StatusBar error>{error} {report&&<button type="button" disabled={locked||!chosen.length} onClick={download}>重试下载</button>}</StatusBar>}
    {report&&<>
      {!!(report.moreIncoming||report.moreSeen)&&<p className="research-hint">新线索和已阅线索各取最近 50 条。另有 {report.moreIncoming} 条新线索和 {report.moreSeen} 条已阅线索未列出。</p>}
      {report.unavailable>0&&<p className="research-hint">{report.unavailable} 条材料已更新或不再公开，已跳过。</p>}
      {!available?<p className="research-hint">还没有可对照的文章材料。可以从检索结果收录文章段落，或等专题出现新线索。</p>:<>
        <div className="research-answer">
          <p className="research-question">{report.question}</p>
          <p>{incoming.length?'共 '+incoming.length+' 条新线索，其中 '+repeated.length+' 条与其他摘录文字相同。':'暂无新线索，可以回顾已收录或已阅的材料。'}</p>
          <p className="research-hint">下载文件仅包含专题问题和所选文章材料。笔记与划线不会导出，文件不会自动上传。</p>
          <div className="research-row">
            <div className="research-actions">
              <span role="status">已选 {chosen.length} / {materials.length}</span>
              <button type="button" disabled={locked} onClick={()=>setChosen(chosen.length===materials.length?[]:materials.map(m=>m.number))}>
                {chosen.length===materials.length?'清空选择':'全选'}
              </button>
            </div>
            <button type="button" className="research-secondary" disabled={locked||!chosen.length} onClick={()=>void download()}>
              {busy==='download'?'正在核对…':'下载研究材料'}
            </button>
          </div>
          <details className="research-guide">
            <summary>怎样用这些材料做研究？</summary>
            <p>先勾选想比较的新旧摘录。若允许 Codex 处理问题和摘录，可在本项目的对话中附上下载的文件，用 <code>$agidawn-research</code> 分析新增证据、适用条件和仍待验证的问题。</p>
          </details>
        </div>
        {(['incoming','pinned','seen'] as const).map(group=>{
          const rows=materials.filter(m=>m.group===group);
          return rows.length>0&&<section className="research-group" key={group} aria-label={groups[group]}>
            <h2>{groups[group]} · {rows.length}</h2>{rows.map(item)}
          </section>;
        })}
      </>}
    </>}
  </section>;
}
