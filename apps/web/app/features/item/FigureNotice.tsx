import { toast } from "../../components/ui/Toast";
import {lazy,Suspense,useEffect,useId,useRef,useState} from 'react';
import type {BodyIssue} from '@agidawn/contracts/site';
import {IconClose,IconEyeOff,IconInfo} from '../../components/icons';
import {hideFigureNotices,restoreFigureNotices,useFigureNotices} from '../../lib/local-state';

const FigureDismissMenu=lazy(()=>import('./FigureDismissMenu'));
const SOURCE_STYLE_ISSUES=new Set(['图表依赖原站样式，保存的图形可能不完整。','图表依赖原站样式，保留了文字说明，请对照原文。']);

// Keep the same Tab stop while Suspense replaces the pending button with the menu trigger.
function preserveDismissFocus(button:HTMLButtonElement|null){
  if(!button)return;
  return ()=>{
    if(document.activeElement!==button)return;
    const group=button.parentElement;
    queueMicrotask(()=>{
      if(document.activeElement===document.body)group?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus({preventScroll:true});
    });
  };
}

export function FigureNotice({issues,onDismiss}:{issues:BodyIssue[];onDismiss:()=>void}){
  const preference=useFigureNotices(),[dismissed,setDismissed]=useState(false),[expanded,setExpanded]=useState(false),[message,setMessage]=useState(''),details=useRef<HTMLDivElement>(null),id=useId();
  const hoverTimer=useRef<number|undefined>(undefined);
  const hidden=preference.hidden||dismissed;
  const messages=[...new Set(issues.filter(({message})=>!SOURCE_STYLE_ISSUES.has(message)).map(({message})=>message))],hasDetails=messages.length>0;
  const cancelHover=()=>{window.clearTimeout(hoverTimer.current);hoverTimer.current=undefined;};
  const close=()=>{cancelHover();setExpanded(false);};
  const open=()=>{cancelHover();setExpanded(true);};
  const startHover=()=>{
    if(!hasDetails||expanded)return;
    cancelHover();
    hoverTimer.current=window.setTimeout(()=>{
      hoverTimer.current=undefined;
      if(details.current?.matches(':hover'))setExpanded(true);
    },600);
  };
  useEffect(()=>{
    if(hidden||!hasDetails){setExpanded(false);return;}
    const outside=(event:PointerEvent)=>{if(!details.current?.contains(event.target as Node))close();};
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape')return;
      cancelHover();
      if(expanded){event.preventDefault();event.stopPropagation();setExpanded(false);}
    };
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    document.addEventListener('scroll',cancelHover,true);
    return()=>{
      cancelHover();document.removeEventListener('scroll',cancelHover,true);
      document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);
    };
  },[expanded,hidden,hasDetails]);
  const hide=(all:boolean)=>{
    const saved=all?hideFigureNotices():true;
    if(!all)setDismissed(true);
    else if(saved)toast('已隐藏图表提示','ok',{key:'figures',public:true,icon:IconEyeOff,action:{
      label:'撤销',pending:'正在恢复图表提示…',failure:'暂时无法恢复图表提示。',run:()=>restoreFigureNotices()
        ?{text:'已恢复图表提示'}:{text:'已在当前标签页恢复，浏览器未能记住设置。',tone:'warning'},
    }});
    close();setMessage(saved?'':'已在当前标签页隐藏，浏览器未能记住设置。');onDismiss();
  };
  if(!issues.length||(hidden&&!message))return null;
  const missing=issues.some(issue=>/部分图表未保存|此图未保存/.test(issue.message));
  const label=<><IconInfo size={16}/><span>{missing?'部分图表未保存':'部分图表可能显示不完整'}</span></>;
  return <div className="article-figure-notice">
    {!hidden&&<>
      <div className="flex items-center gap-2">
        <div ref={details} className="article-figure-details" onMouseEnter={startHover} onMouseLeave={()=>{
          cancelHover();if(!details.current?.querySelector(':focus-visible'))setExpanded(false);
        }} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node)&&!event.currentTarget.matches(':hover'))close();}}>
          {hasDetails?<button type="button" data-interactive="true" aria-describedby={expanded?id:undefined} onFocus={open} onClick={open} className="article-figure-trigger">{label}</button>:<span className="article-figure-trigger">{label}</span>}
          {hasDetails&&expanded&&<div id={id} role="tooltip" className="article-figure-tooltip"><ul>{messages.map(message=><li key={message}>{message}</li>)}</ul></div>}
        </div>
        <Suspense fallback={<button ref={preserveDismissFocus} type="button" aria-label="关闭图表提示" aria-disabled="true" aria-busy="true" className="grid size-11 place-items-center rounded-control text-ink-3 focus-visible:outline-2 focus-visible:outline-accent"><IconClose size={18}/></button>}>
          <FigureDismissMenu onHide={hide}/>
        </Suspense>
      </div>
    </>}
    {hidden&&message&&<p role="status">{message}</p>}
  </div>;
}
