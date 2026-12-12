import {useEffect,useState,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {parallelBlocks,type ParallelText} from '@agidawn/contracts/site';

type Entry=ParallelText&{host:HTMLElement};

export function ParallelReading({body,lines}:{body:RefObject<HTMLDivElement|null>;lines:ParallelText[]}){
  const [entries,setEntries]=useState<Entry[]>([]);
  const [all,setAll]=useState(false),[single,setSingle]=useState<number|null>(null);
  useEffect(()=>{
    const blocks=body.current?.querySelectorAll<HTMLElement>(parallelBlocks);
    setEntries(lines.flatMap(line=>{
      const host=blocks?.[line.block];
      return host?[{...line,host}]:[];
    }));
  },[body,lines]);
  return <>
    <button type="button" className="parallel-toggle" aria-pressed={all} onClick={()=>{setSingle(null);setAll(!all);}}>逐段对照</button>
    {entries.map(({block,original,host})=>{
      const open=single===block;
      return createPortal(<>
        {!all&&host.matches('.article-prose > p')&&<button type="button" className="parallel-trigger" aria-expanded={open}
          aria-label={open?'收起本段原文':'查看本段原文'} title={open?'收起本段原文':'查看本段原文'}
          onClick={()=>setSingle(open?null:block)}
          onKeyDown={event=>{if(event.key==='Escape'&&open){event.preventDefault();setSingle(null);}}}>原</button>}
        {(all||open)&&<span data-parallel="" dir="auto">{original}</span>}
      </>,host,String(block));
    })}
  </>;
}
