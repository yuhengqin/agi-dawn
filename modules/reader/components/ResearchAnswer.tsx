import {StatusBar} from "../../../apps/web/app/components/ui/StatusBar.tsx";
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {useOutletContext} from 'react-router';
import {ownerRequest,OwnerRequestError} from '../client.ts';
import type {ResearchAnswer as Answer,ResearchHit} from '../contracts.ts';
import {asRef,refKey} from '../research-links.ts';

type Entry={hit:ResearchHit;number:number};
interface Props {
  source:string;
  identity:string;
  question:string;
  items:Entry[];
  children:(entry:Entry,selector:ReactNode)=>ReactNode;
}

/** Source numbers remain attached to the same evidence when the display order changes. */
export default function ResearchAnswer({question,items,children,source,identity}:Props){
  const {sessionViews}=useOutletContext<{sessionViews:Map<string,unknown>}>();
  const key="reader.answer."+source;
  const [chosen,setChosen]=useState(()=>{
    const prior=sessionViews.get(key) as {identity:string;chosen:number[]}|undefined;
    return prior?.identity===identity ? prior.chosen : items.map(item=>item.number).sort((a,b)=>a-b).slice(0,3);
  });
  useEffect(()=>{sessionViews.set(key,{identity,chosen});},[sessionViews,key,identity,chosen]);
  const [response,setResponse]=useState<Answer|null>(null);
  const [stopped,setStopped]=useState(false);
  const [working,setWorking]=useState(false),[error,setError]=useState('');
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const choose=(n:number)=>{
    setStopped(false);setResponse(null);setError('');
    setChosen(list=>list.includes(n)?list.filter(id=>id!==n):[...list,n]);
  };
  const selected=chosen.flatMap(n=>items.filter(item=>item.number===n));
  const ask=async()=>{
    if(!selected.length||active.current)return;
    const abort=active.current=new AbortController();
    setWorking(true);setStopped(false);setResponse(null);setError('');
    try{
      const refs=selected.map(item=>asRef(item.hit));
      const answer=await ownerRequest<Answer>('/api/admin/reader/research/answer','POST',{question,refs},{signal:abort.signal});
      if(!abort.signal.aborted)setResponse(answer);
    }catch(err){
      if(!abort.signal.aborted)setError(err instanceof OwnerRequestError&&[409,503].includes(err.status)?err.message:
        '回答生成失败，请稍后再试。仍可查阅下面的材料。');
    }finally{if(!abort.signal.aborted){active.current=null;setWorking(false);}}
  };
  function stop(){
    active.current?.abort();
    active.current=null;
    setWorking(false);setStopped(true);
  }
  const go=(number:number)=>{
    const source=document.getElementById('evidence-'+number);
    source?.focus({preventScroll:true});source?.scrollIntoView({block:'center',behavior:'instant'});
  };
  return <>
    <section className="research-answer" aria-label="根据材料回答">
      <p className="research-question">{question}</p>
      <div className="research-row">
        <p>已选 {selected.length} / 4 段 · 仅在本机处理</p>
        <button type="button" className="research-secondary" disabled={working||!selected.length} onClick={()=>void ask()}>
          {working?'正在生成…':response?'重新回答':'根据所选材料回答'}
        </button>
      </div>
      {working&&<StatusBar>正在核对所选材料，生成回答可能需要一两分钟。 <button type="button" onClick={stop}>停止等待</button></StatusBar>}
      {stopped&&<StatusBar>已停止等待，所选材料已保留。正在生成的回答不会显示。</StatusBar>}
      {error&&<StatusBar error>{error}</StatusBar>}
      {response&&<div role="status">
        {response.claims.length?<>
          <h3>本机生成的回答</h3>
          {response.claims.map(claim=>{
            const source=selected[claim.source-1]!;
            return <div key={refKey(source.hit)} className="research-claim">
              <p>{claim.answer} <button type="button" aria-label={'查看材料 '+source.number} onClick={()=>go(source.number)}>[{source.number}]</button></p>
              <blockquote>{claim.quote}</blockquote>
            </div>;
          })}
          <p className="research-hint">引用已逐字匹配。请核对回答是否符合原意。</p>
        </>:<p>没有找到可核对的回答。试试改选材料或换个问法。</p>}
      </div>}
    </section>
    {items.map(entry=>children(entry,<label className="research-pick">
      <input type="checkbox" aria-label={'选用材料 '+entry.number} checked={chosen.includes(entry.number)}
        disabled={working||!chosen.includes(entry.number)&&chosen.length>=4} onChange={()=>choose(entry.number)}/>用于回答
    </label>))}
  </>;
}
