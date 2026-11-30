import {useEffect,useId,useLayoutEffect,useRef,useState,type MouseEvent} from 'react';
import type {OutlineEntry} from '@agidawn/contracts/site';
import {IconChevronDown,IconChevronLeft,IconChevronRight,IconList} from '../../components/icons';
import {useContainedScroll} from '../../components/ui/Page';
import {useCurrentSection} from '../../lib/motion';
import {READING_DISPLAY_CHANGE_EVENT} from '../../lib/local-state';
import {captureReadingPoint,restoreReadingPoint,type ReadingPoint} from '../../lib/reading-position';

export function useArticleReading(outline:OutlineEntry[],html:string|null,focus:boolean,outlineCollapsed:boolean){
  const scope=useRef<HTMLDivElement>(null),body=useRef<HTMLDivElement>(null),toolbar=useRef<HTMLDivElement>(null);
  const [progress,setProgress]=useState(0),[current,go]=useCurrentSection(outline.map(entry=>entry.id),!!html,0.25);
  const held=useRef<{point:ReadingPoint;bySection:boolean}|null>(null);
  const ids=useRef(outline.map(entry=>entry.id));ids.current=outline.map(entry=>entry.id);
  const stop=()=>{held.current=null;};
  const preserve=()=>{
    const root=body.current,point=root&&captureReadingPoint(root,ids.current);
    held.current=point?{point,bySection:!!ids.current.length}:null;
  };
  const adjust=()=>{if(body.current&&held.current)restoreReadingPoint(body.current,ids.current,held.current.point,held.current.bySection);};
  const measure=()=>scope.current?.style.setProperty('--article-toolbar-h',(toolbar.current?.getBoundingClientRect().height??0)+'px');
  useLayoutEffect(()=>{measure();adjust();},[html,focus,outlineCollapsed]);
  useLayoutEffect(()=>{
    if(!body.current||!scope.current)return;
    const root=body.current,bar=toolbar.current,container=scope.current;
    const fill=container.querySelector<HTMLElement>('.article-progress > div');
    let frame=0,layoutChanged=true;
    const update=()=>{
      frame=0;
      if(layoutChanged){layoutChanged=false;measure();adjust();}
      const box=root.getBoundingClientRect(),offset=parseFloat(getComputedStyle(root).scrollMarginTop)||0;
      const distance=box.height-window.innerHeight+offset;
      const value=distance>0?Math.min(1,Math.max(0,(offset-box.top)/distance)):(box.bottom<=window.innerHeight?1:0);
      if(fill)fill.style.transform=`scaleX(${value})`;
      setProgress(Math.round(value*100));
    };
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(update);};
    const layout=()=>{layoutChanged=true;schedule();};
    const display=()=>{const point=captureReadingPoint(root,ids.current);held.current=point?{point,bySection:!!ids.current.length}:null;layout();};
    const keydown=(event:KeyboardEvent)=>{if(event.target instanceof Element&&event.target.closest('input,textarea,select,[contenteditable]'))return;if(['ArrowDown','ArrowUp','PageDown','PageUp','Home','End',' '].includes(event.key))stop();};
    const pointer=(event:PointerEvent)=>{if(!(event.target instanceof Element&&container.contains(event.target)&&event.target.closest('[data-reading-controls]')))stop();};
    const observer=new ResizeObserver(layout);observer.observe(root);if(bar)observer.observe(bar);update();
    window.addEventListener('scroll',schedule,{passive:true});window.addEventListener('resize',layout);
    window.addEventListener(READING_DISPLAY_CHANGE_EVENT,display);window.addEventListener('wheel',stop,{passive:true});window.addEventListener('touchmove',stop,{passive:true});window.addEventListener('keydown',keydown);window.addEventListener('pointerdown',pointer);window.addEventListener('popstate',stop);
    return()=>{observer.disconnect();cancelAnimationFrame(frame);window.removeEventListener('scroll',schedule);window.removeEventListener('resize',layout);window.removeEventListener(READING_DISPLAY_CHANGE_EVENT,display);window.removeEventListener('wheel',stop);window.removeEventListener('touchmove',stop);window.removeEventListener('keydown',keydown);window.removeEventListener('pointerdown',pointer);window.removeEventListener('popstate',stop);};
  },[!!html]);
  const navigate=(id:string)=>{stop();go(id);const target=document.getElementById(id);target?.setAttribute('tabindex','-1');target?.focus({preventScroll:true});};
  return {scope,body,toolbar,current,progress,preserve,navigate,stop};
}

type OutlineProps={
  outline:OutlineEntry[];current:string|null;navigate:(id:string)=>void;
  expanded:Record<string,boolean>;onExpand:(id:string,open:boolean)=>void;
};
const fullyExpandedOutlineLimit=10;
function OutlineLinks({outline,current,navigate,expanded,onExpand}:OutlineProps){
  const ancestors:string[][]=[];
  const stack:OutlineEntry[]=[];
  for(const entry of outline){while(stack.length&&stack.at(-1)!.level>=entry.level)stack.pop();ancestors.push(stack.map(parent=>parent.id));stack.push(entry);}
  const currentIndex=outline.findIndex(entry=>entry.id===current),activeParents=currentIndex<0?[]:ancestors[currentIndex]!;
  const open=(id:string)=>expanded[id]??(outline.length<=fullyExpandedOutlineLimit||id===current||activeParents.includes(id));
  const click=(event:MouseEvent<HTMLAnchorElement>,id:string)=>{if(event.button||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;event.preventDefault();navigate(id);};
  return <ol className="article-outline-list">{outline.map((entry,index)=>{
    const children=(outline[index+1]?.level??0)>entry.level,active=entry.id===current,containsCurrent=!open(entry.id)&&activeParents.includes(entry.id);
    return <li key={entry.id} hidden={ancestors[index]!.some(id=>!open(id))} style={{paddingInlineStart:ancestors[index]!.length*12}}>
      <a href={'#'+entry.id} aria-current={active||containsCurrent?'location':undefined} aria-label={containsCurrent?`${entry.text}（当前章节：${outline[currentIndex]?.text}）`:undefined} title={containsCurrent?`当前章节：${outline[currentIndex]?.text}`:undefined} onClick={event=>click(event,entry.id)}>{entry.text}{containsCurrent&&<span className="ml-1 text-[11px] font-normal">· 当前章节</span>}</a>
      {children&&<button type="button" aria-expanded={open(entry.id)} aria-label={`${open(entry.id)?'收起':'展开'}：${entry.text}`} onClick={()=>onExpand(entry.id,!open(entry.id))}><IconChevronDown size={14}/></button>}
    </li>;
  })}</ol>;
}

export function ArticleOutline({collapsed,onToggle,...props}:OutlineProps&{progress:number;collapsed:boolean;onToggle:()=>void}){
  const id=useId();
  const [nav,overscroll]=useContainedScroll<HTMLElement>();
  const [fade,setFade]=useState({top:false,bottom:false});
  useEffect(()=>{
    if(collapsed)return;
    const box=nav.current,active=box?.querySelector<HTMLElement>('[aria-current="location"]');if(!box||!active)return;
    const outer=box.getBoundingClientRect(),inner=active.getBoundingClientRect();
    if(inner.top<outer.top)box.scrollTop-=outer.top-inner.top;else if(inner.bottom>outer.bottom)box.scrollTop+=inner.bottom-outer.bottom;
  },[props.current,collapsed]);
  useEffect(()=>{
    const box=nav.current;
    if(!box||collapsed){setFade(prev=>prev.top||prev.bottom?{top:false,bottom:false}:prev);return;}
    const update=()=>{
      const overflow=box.scrollHeight>box.clientHeight+2;
      const top=overflow&&box.scrollTop>2,bottom=overflow&&box.scrollTop+box.clientHeight<box.scrollHeight-2;
      setFade(prev=>prev.top===top&&prev.bottom===bottom?prev:{top,bottom});
    };
    update();
    box.addEventListener('scroll',update,{passive:true});
    const observer=new ResizeObserver(update);
    observer.observe(box);
    for(const child of box.children)observer.observe(child);
    return()=>{box.removeEventListener('scroll',update);observer.disconnect();};
  },[collapsed,props.outline]);
  const label=collapsed?'展开本文目录':'收起本文目录';
  return <section className="article-outline-section" data-reading-controls>
    <div className="article-outline-header">
      <button type="button" className="article-outline-toggle" aria-label={label} title={label} aria-expanded={!collapsed} aria-controls={id} onClick={onToggle}>
        {collapsed?<><IconChevronLeft size={14}/><IconList size={16}/></>:<IconChevronRight size={16}/>}
      </button>
      <h2 hidden={collapsed}>本文目录</h2>
      <span hidden={collapsed} className="article-outline-progress" aria-hidden="true">{props.progress}%</span>
    </div>
    <nav id={id} ref={nav} hidden={collapsed} aria-label="本文目录" data-fade-top={fade.top||undefined} data-fade-bottom={fade.bottom||undefined} tabIndex={overscroll?0:undefined} className={`article-outline scrollbar-thin overflow-y-auto ${overscroll}`}
      onKeyDown={event=>{const box=event.currentTarget;if(box.scrollHeight<=box.clientHeight||event.altKey||event.ctrlKey||event.metaKey)return;
        const up=['ArrowUp','PageUp','Home'].includes(event.key)||(event.key===' '&&event.shiftKey),down=['ArrowDown','PageDown','End'].includes(event.key)||(event.key===' '&&!event.shiftKey);
        if((up&&box.scrollTop<=0)||(down&&box.scrollTop+box.clientHeight>=box.scrollHeight-1))event.preventDefault();}}><OutlineLinks {...props}/></nav>
  </section>;
}

export function MobileArticleOutline(props:OutlineProps&{progress:number}){
  const details=useRef<HTMLDetailsElement>(null);
  const fit=()=>{
    if(!details.current?.open)return;
    const panel=details.current.querySelector<HTMLElement>('nav')!;
    panel.style.maxHeight=`min(60dvh, ${Math.max(0,window.innerHeight-panel.getBoundingClientRect().top-12)}px)`;
  };
  useEffect(()=>{
    const outside=(event:PointerEvent)=>{if(details.current&&!details.current.contains(event.target as Node))details.current.open=false;};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'&&details.current?.open){details.current.open=false;details.current.querySelector('summary')?.focus();}};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);window.addEventListener('resize',fit);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);window.removeEventListener('resize',fit);};
  },[]);
  return <details ref={details} onToggle={fit} className="article-mobile-outline lg:hidden" onBlur={event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget as Node))event.currentTarget.open=false;}}>
    <summary aria-label="展开文章目录" className="flex min-h-11 cursor-pointer items-center gap-2 text-[13px]"><span className="shrink-0 font-medium">本文目录</span><span className="min-w-0 flex-1 truncate text-ink-3">{props.outline.find(entry=>entry.id===props.current)?.text??'文章开头'}</span><span className="tabular-nums text-ink-3" aria-hidden="true">{props.progress}%</span><IconChevronDown size={14}/></summary>
    <nav aria-label="折叠文章目录" className="article-mobile-outline-panel scrollbar-thin"><OutlineLinks {...props} navigate={id=>{if(details.current)details.current.open=false;props.navigate(id);}}/></nav>
  </details>;
}

export function ArticleProgress({progress}:{progress:number}){
  return <div className="article-progress" role="progressbar" aria-label="正文阅读进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><div/></div>;
}
