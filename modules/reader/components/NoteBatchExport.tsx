import {StatusBar} from "../../../apps/web/app/components/ui/StatusBar.tsx";
import {toast} from "../../../apps/web/app/components/ui/Toast.tsx";
import {useId,useLayoutEffect,useRef,useState} from 'react';
import {useOutletContext} from 'react-router';
import {onDownloadDeparture} from "./download-departure.ts";
import {ownerDownload,OwnerRequestError} from '../client.ts';
import type {ReaderLibrary} from '../contracts.ts';

export default function NoteBatchExport({ids,result,blocked,onBusy}:{ids:string[];result:ReaderLibrary['items'];blocked:boolean;onBusy:(value:boolean)=>void}){
  const [running,setRunning]=useState(false),[leaving,setLeaving]=useState(false),[error,setError]=useState('');
  const description=useId();
  const pending=useRef<AbortController|null>(null),generation=useRef(0),departing=useRef(false),url=useRef<string|null>(null),key=JSON.stringify(ids);
  const {expireSession}=useOutletContext<{expireSession:()=>void}>();
  const invalidate=()=>{generation.current++;pending.current?.abort();pending.current=null;if(url.current){URL.revokeObjectURL(url.current);url.current=null;}};
  // Invalidate before a changed selection/result can accept a late private response.
  useLayoutEffect(()=>{
    invalidate();setRunning(false);onBusy(false);setError('');
    return()=>{invalidate();onBusy(false);};
  },[key,result,blocked,onBusy]);
  useLayoutEffect(()=>{
    const cancel=()=>{invalidate();setRunning(false);onBusy(false);};
    return onDownloadDeparture(cancel, () => { departing.current=true; setLeaving(true); });
  },[onBusy]);
  const download=async()=>{
    if(blocked||departing.current||pending.current||!ids.length)return;
    invalidate();const started=generation.current,abort=new AbortController();pending.current=abort;setRunning(true);onBusy(true);setError('');
    try{
      const blob=await ownerDownload('/api/admin/reader/notes/export.zip','POST',{articleIds:ids},{signal:abort.signal});
      if(abort.signal.aborted||started!==generation.current)return;
      url.current=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url.current;link.download='reading-notes.zip';link.click();toast(`${ids.length} 篇文章的笔记已打包，开始下载`);
    }catch(error){
      if(error instanceof OwnerRequestError&&error.status===401)expireSession();
      else if(!abort.signal.aborted&&started===generation.current)setError(error instanceof OwnerRequestError?`导出失败：${error.message}。选择和整理草稿已保留。`:'导出失败，请重试。选择和整理草稿已保留。');
    }finally{if(started===generation.current){pending.current=null;setRunning(false);onBusy(false);}}
  };
  return <section aria-label="批量导出笔记" aria-busy={running} className="min-w-0">
    <button type="button" disabled={blocked||running||leaving||!ids.length} aria-describedby={description} className="min-h-9 rounded-control border border-line-strong px-3 text-sm disabled:opacity-50" onClick={()=>void download()}>{running?'导出中…':'导出所选整篇笔记 Markdown（ZIP）'}</button>
    <p id={description} className="mt-1 text-xs text-ink-3">仅含已保存的整篇笔记，不含划线、选区笔记或草稿。每篇一个文件，空笔记也保留。</p>
    {running&&<StatusBar>正在打包 {ids.length} 篇文章的已保存笔记…</StatusBar>}
    {error&&<StatusBar error>{error} <button type="button" className="underline" disabled={blocked||leaving||!ids.length} onClick={download}>重试导出</button></StatusBar>}
  </section>;
}
