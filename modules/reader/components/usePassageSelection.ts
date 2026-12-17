import {useEffectEvent,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {annotationColors,type AnnotationColor,type Passage,type PassageAnnotation} from '../contracts.ts';
import {indexPassages,paintRanges,passageRanges,selectedPassage} from './passage-text.ts';
import {revealRangeHorizontally} from '../../../apps/web/app/lib/reading-position.ts';

export interface PassagePick {passage:Passage; ranges:Range[]; pinned:boolean; mark?:PassageAnnotation}
export interface MarginMarkerCluster {key:string; top:number; marks:PassageAnnotation[]}
export interface EditingPassage extends Passage {bodyKey:string; color:AnnotationColor}

function clustersEqual(a:MarginMarkerCluster[],b:MarginMarkerCluster[]){
  return a.length===b.length&&a.every((item,i)=>{
    const other=b[i]!;
    return item.key===other.key&&item.top===other.top&&item.marks.length===other.marks.length
      &&item.marks.every((m,j)=>m.id===other.marks[j]!.id&&m.color===other.marks[j]!.color&&m.note===other.marks[j]!.note);
  });
}

export function usePassageSelection(
  body:RefObject<HTMLDivElement|null>,
  bodyKey:string,
  marks:PassageAnnotation[],
  locked:boolean,
  editing?:EditingPassage|null,
  onClickMark?:(hit:{mark:PassageAnnotation;ranges:Range[]})=>boolean|void,
  onDismissOverlays?:()=>void,
){
  const [pick,setPick]=useState<PassagePick|null>(null);
  const [linkMessage,setLinkMessage]=useState('');
  const [markerClusters,setMarkerClusters]=useState<MarginMarkerCluster[]>([]);
  const toolbar=useRef<HTMLDivElement>(null);
  const index=useRef<ReturnType<typeof indexPassages>|null>(null);
  const painted=useRef<Array<{mark:PassageAnnotation;ranges:Range[]}>>([]);
  const locatedHash=useRef('');
  const readIndex=()=>index.current??=indexPassages(body.current!);
  const clear=()=>{
    const selection=document.getSelection();
    if(selection?.rangeCount&&body.current?.contains(selection.getRangeAt(0).commonAncestorContainer))selection.removeAllRanges();
    setPick(null);
  };
  const resume=()=>{
    if(!pick)return;
    setPick({...pick,pinned:true});
    requestAnimationFrame(()=>{
      const range=pick.ranges[0],selection=document.getSelection();
      if(!toolbar.current||!range||!body.current?.contains(range.commonAncestorContainer))return;
      if(!pick.pinned&&selection){selection.removeAllRanges();selection.addRange(range);}
      (toolbar.current.querySelector<HTMLButtonElement>('[data-passage-share]')??toolbar.current.querySelector<HTMLButtonElement>('.passage-more button'))?.focus({preventScroll:true});
    });
  };
  const computeMarkers=useEffectEvent(()=>{
    const root=body.current;
    if(!root){setMarkerClusters([]);return;}
    const rootRect=root.getBoundingClientRect();
    const raw:Array<{mark:PassageAnnotation;top:number;lineTop:number;lineBottom:number}>=[];
    for(const {mark,ranges} of painted.current){
      if(!mark.note.trim())continue;
      const rects=ranges.flatMap(range=>[...range.getClientRects()]).filter(r=>r.width>0&&r.height>0);
      const anchor=rects.at(-1)??ranges.at(-1)?.endContainer.parentElement?.closest('.code-block')?.getBoundingClientRect();
      if(!anchor)continue;
      const top=Math.max(0,Math.round(anchor.top-rootRect.top+(anchor.height-24)/2));
      raw.push({mark,top,lineTop:anchor.top-rootRect.top,lineBottom:anchor.bottom-rootRect.top});
    }
    raw.sort((a,b)=>a.top-b.top||a.mark.start-b.mark.start);
    const groups:Array<MarginMarkerCluster&{lineTop:number;lineBottom:number}>=[];
    for(const item of raw){
      const prev=groups.at(-1);
      if(prev&&item.lineTop<prev.lineBottom-2&&item.lineBottom>prev.lineTop+2){
        prev.marks.push(item.mark);
        prev.key+='+'+item.mark.id;
        prev.lineTop=Math.min(prev.lineTop,item.lineTop);
        prev.lineBottom=Math.max(prev.lineBottom,item.lineBottom);
      }else{
        const top=prev?Math.max(item.top,prev.top+26):item.top;
        groups.push({key:item.mark.id,top,marks:[item.mark],lineTop:item.lineTop,lineBottom:item.lineBottom});
      }
    }
    const next=groups.map(({key,top,marks})=>({key,top,marks}));
    setMarkerClusters(previous=>clustersEqual(previous,next)?previous:next);
  });
  const paint=useEffectEvent(()=>{
    if(!body.current)return;
    const idx=readIndex();
    painted.current=marks.filter(mark=>mark.bodyKey===bodyKey).map(mark=>({mark,ranges:passageRanges(idx,mark.start,mark.end,mark.quote)}));
    for(const color of annotationColors){
      paintRanges('passage-'+color,painted.current.filter(entry=>entry.mark.color===color).flatMap(entry=>entry.ranges));
    }
    if(editing&&editing.bodyKey===bodyKey){
      paintRanges('passage-editing',passageRanges(idx,editing.start,editing.end,editing.quote));
    }else{
      CSS.highlights?.delete('passage-editing');
    }
    computeMarkers();
  });
  const reveal=(range:Range)=>{
    revealRangeHorizontally(range,body.current);
    const box=range.getBoundingClientRect();
    window.scrollBy({top:box.top-innerHeight/3,behavior:'instant'});
  };
  const locateMark=(mark:PassageAnnotation,pinToolbar=true)=>{
    if(mark.bodyKey!==bodyKey){
      const current=readIndex(),start=current.text.indexOf(mark.quote);
      if(start<0||current.text.indexOf(mark.quote,start+1)!==-1)return false;
      const end=start+mark.quote.length;
      if(current.runs.some(run=>run.start<end&&run.end>start&&run.node.parentElement?.closest('[hidden]')))return false;
      const matches=passageRanges(current,start,end,mark.quote);
      const first=matches[0];
      if(!first)return false;
      // Only preview an exact, unique match. Editing and sharing still use their original version.
      paintRanges('passage-earlier',matches);
      requestAnimationFrame(()=>{
        if(!first.startContainer.isConnected||!body.current)return;
        if(pinToolbar)body.current?.focus({preventScroll:true});
        reveal(first);
      });
      return true;
    }
    const ranges=painted.current.find(entry=>entry.mark.id===mark.id)?.ranges;
    const first=ranges?.[0];
    if(!first)return false;
    requestAnimationFrame(()=>{
      if(!first.startContainer.isConnected)return;
      if(pinToolbar){
        body.current?.focus({preventScroll:true});
        reveal(first);
        setPick({mark,passage:mark,ranges,pinned:true});
      }else{
        reveal(first);
        paintRanges('passage-shared',ranges);
      }
    });
    return true;
  };
  const locateHash=(hash:string,scroll=true)=>{
    const match=/^#passage-([0-9a-f]{64})-(\d{1,10})-(\d{1,10})$/.exec(hash);
    locatedHash.current=match?hash:'';
    const ranges=match&&match[1]===bodyKey?passageRanges(readIndex(),Number(match[2]),Number(match[3])):[];
    paintRanges('passage-shared',ranges);
    setLinkMessage(match&&!ranges.length?'正文已更新或选段已折叠，暂时无法定位这段摘录。':'');
    if(scroll&&ranges[0])reveal(ranges[0]);
    return ranges.length>0;
  };
  const shared=useEffectEvent((scroll:boolean)=>{
    locateHash(scroll?location.hash:(locatedHash.current||location.hash),scroll);
  });
  const readSelection=useEffectEvent(()=>{
    if(locked||!body.current||toolbar.current?.contains(document.activeElement))return;
    const selection=document.getSelection();
    const range=selection?.rangeCount?selection.getRangeAt(0):null;
    if(!range||range.collapsed||!body.current.contains(range.commonAncestorContainer)){
      setPick(previous=>previous?.pinned?previous:null);return;
    }
    const passage=selectedPassage(body.current,readIndex(),range);
    if(!passage){setPick(null);return;}
    const mark=marks.find(m=>m.bodyKey===bodyKey&&m.start===passage.start&&m.end===passage.end&&m.quote===passage.quote);
    setPick({passage,ranges:[range.cloneRange()],pinned:false,mark});
  });
  const press=useEffectEvent((event:KeyboardEvent)=>{
    if(locked||!pick)return;
    if(event.key==='Escape'){
      event.preventDefault();if(toolbar.current?.contains(document.activeElement))body.current?.focus({preventScroll:true});clear();
    }else if(event.key==='Tab'&&!event.shiftKey&&!toolbar.current?.contains(document.activeElement)){
      const button=toolbar.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
      if(button){event.preventDefault();button.focus({preventScroll:true});}
    }
  });
  const markClick=useEffectEvent((event:MouseEvent)=>{
    if(locked||event.button||!document.getSelection()?.isCollapsed||!(event.target instanceof Element)||event.target.closest('a,button,[role="button"],.passage-margin-rail'))return;
    const hit=painted.current.find(({ranges})=>ranges.some(range=>[...range.getClientRects()].some(box=>
      event.clientX>=box.left&&event.clientX<=box.right&&event.clientY>=box.top&&event.clientY<=box.bottom)));
    if(!hit)return;
    if(onClickMark?.(hit)){setPick(null);return;}
    setPick({passage:hit.mark,mark:hit.mark,ranges:hit.ranges,pinned:true});
  });
  useLayoutEffect(()=>{
    const root=body.current;
    if(!root)return;
    let dragging=false;
    const change=()=>{if(!dragging)readSelection();};
    const down=(event:PointerEvent)=>{
      CSS.highlights?.delete('passage-earlier');
      if(!(event.target instanceof Element)||event.target.closest('dialog,.passage-peek,.passage-margin-rail')||toolbar.current?.contains(event.target))return;
      onDismissOverlays?.();
      if(event.target.closest('.note-window')){setPick(null);return;}
      dragging=root.contains(event.target);setPick(null);
    };
    const up=()=>{if(dragging){dragging=false;readSelection();}};
    const locate=()=>shared(true);
    const observer=new MutationObserver(records=>{
      if(records.every(r=>r.target instanceof Element&&r.target.closest('.passage-margin-rail')))return;
      index.current=null;paint();shared(false);change();
    });
    observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden']});
    const resize=new ResizeObserver(()=>computeMarkers());
    resize.observe(root);
    locate();change();
    document.addEventListener('selectionchange',change);document.addEventListener('pointerdown',down);
    document.addEventListener('pointerup',up);document.addEventListener('pointercancel',up);
    document.addEventListener('keydown',press);root.addEventListener('click',markClick);
    window.addEventListener('hashchange',locate);window.addEventListener('resize',computeMarkers);
    return ()=>{
      observer.disconnect();resize.disconnect();index.current=null;
      document.removeEventListener('selectionchange',change);document.removeEventListener('pointerdown',down);
      document.removeEventListener('pointerup',up);document.removeEventListener('pointercancel',up);
      document.removeEventListener('keydown',press);root.removeEventListener('click',markClick);
      window.removeEventListener('hashchange',locate);window.removeEventListener('resize',computeMarkers);
      CSS.highlights?.delete('passage-shared');
    };
  },[body,bodyKey]);
  useLayoutEffect(()=>{
    if(body.current)paint();
    return ()=>{
      painted.current=[];
      CSS.highlights?.delete('passage-earlier');
      CSS.highlights?.delete('passage-editing');
      for(const color of annotationColors)CSS.highlights?.delete('passage-'+color);
    };
  },[body,bodyKey,marks,editing?.bodyKey,editing?.start,editing?.end,editing?.quote,editing?.color]);
  return {pick,clear,resume,toolbar,linkMessage,markerClusters,locateMark,locateHash};
}

export function anchorPosition(ranges:Range[],width:number,height:number){
  const vw=document.documentElement.clientWidth||innerWidth,vh=innerHeight;
  const line=ranges.flatMap(range=>[...range.getClientRects()]).find(box=>
    box.width>0&&box.height>0&&box.bottom>0&&box.top<vh&&box.right>0&&box.left<vw);
  if(!line)return null;
  const sticky=[...document.querySelectorAll<HTMLElement>('.article-reading-toolbar,.article-search-context[data-sticky="true"]')]
    .reduce((bottom,el)=>{
      const r=el.getBoundingClientRect();
      return r.height>0&&r.top<=4?Math.max(bottom,r.bottom):bottom;
    },0);
  const safeTop=Math.max(8,Math.ceil(sticky)+8);
  let top=line.top>=safeTop+height+8?line.top-height-8:line.bottom+8;
  top=Math.max(safeTop,Math.min(vh-height-8,top));
  let left=Math.max(8,Math.min(vw-width-8,line.left+(line.width-width)/2));
  const noteWin=document.querySelector<HTMLElement>('.note-window:not([data-mode="minimized"])')?.getBoundingClientRect();
  if(noteWin&&top<noteWin.bottom&&top+height>noteWin.top&&left+width>noteWin.left-8&&left<noteWin.right+8){
    const leftCand=noteWin.left-width-12;
    const rightCand=noteWin.right+12;
    const horizontal:number[]=[];
    if(leftCand>=8)horizontal.push(leftCand);
    if(rightCand<=vw-width-8)horizontal.push(rightCand);
    if(horizontal.length){
      left=horizontal.sort((a,b)=>Math.abs(a-left)-Math.abs(b-left))[0]!;
    }else if(noteWin.top-height-8>=safeTop){
      top=noteWin.top-height-8;
    }else if(noteWin.bottom+8<=vh-height-8){
      top=noteWin.bottom+8;
    }
  }
  return {left:Math.round(left),top:Math.round(top)};
}

/** Follow the selected line while scrolling, including inside a wide code block. */
export function usePassageToolbar(toolbar:RefObject<HTMLDivElement|null>,pick:PassagePick|null,visible:boolean){
  useLayoutEffect(()=>{
    const bar=toolbar.current;
    if(!bar||!pick||!visible)return;
    const position=()=>{
      const {width,height}=bar.getBoundingClientRect();
      const pos=anchorPosition(pick.ranges,width,height);
      if(!pos){bar.style.visibility='hidden';return;}
      bar.style.visibility='visible';
      bar.style.left=pos.left+'px';
      bar.style.top=pos.top+'px';
    };
    position();
    const observer=new ResizeObserver(position);observer.observe(bar);
    window.addEventListener('scroll',position,true);window.addEventListener('resize',position);
    return ()=>{observer.disconnect();window.removeEventListener('scroll',position,true);window.removeEventListener('resize',position);};
  },[toolbar,pick,visible]);
}
