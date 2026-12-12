import {useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {Link} from 'react-router';
import type {ReaderItemDetail,ReferenceArticle} from '@agidawn/contracts/site';
import {readerDate} from '../../lib/format';
import {IconExternal} from '../../components/icons';

type Point={x:number;y:number};
type Preview={anchor:HTMLAnchorElement;article:ReferenceArticle;pointer?:Point};
type Props={item:ReaderItemDetail;body:RefObject<HTMLDivElement|null>;listReturn:{to:string;idx?:number}|null};

export function LinkedArticlePreview({item,body,listReturn}:Props){
  const popup=useRef<HTMLDivElement>(null);
  const [preview,setPreview]=useState<Preview|null>(null);
  useEffect(()=>{
    const root=body.current;
    if(!root||!item.references)return;
    const anchors=root.querySelectorAll<HTMLAnchorElement>('a[href]');
    const keys=new Map<HTMLAnchorElement,string>();
    for(const [key,index] of Object.entries(item.references.positions)){
      const node=anchors[index];
      if(node&&/^https?:$/.test(node.protocol))keys.set(node,key);
    }
    if(!keys.size)return;
    let current:HTMLAnchorElement|null=null,request:AbortController|undefined;
    let pointer:Point|undefined;
    let delay=0,leave=0,tabbing=false,focusFrame=0,scrollingToFocus=false;
    const inside=(node:EventTarget|null)=>node instanceof Node&&(current?.contains(node)||popup.current?.contains(node));
    const close=()=>{
      clearTimeout(delay);clearTimeout(leave);cancelAnimationFrame(focusFrame);
      scrollingToFocus=false;request?.abort();current=null;setPreview(null);
    };
    const selection=()=>{if(!document.getSelection()?.isCollapsed)close();};
    function open(anchor:HTMLAnchorElement,mouse?:MouseEvent){
      clearTimeout(leave);
      pointer=mouse?{x:mouse.clientX,y:mouse.clientY}:undefined;
      if(current===anchor)return;
      close();
      const key=keys.get(anchor);
      if(!key||!document.getSelection()?.isCollapsed)return;
      current=anchor;
      if(!mouse){
        // Native Tab may scroll the newly focused anchor into view on the next frame.
        scrollingToFocus=true;
        focusFrame=requestAnimationFrame(()=>{focusFrame=requestAnimationFrame(()=>{scrollingToFocus=false;});});
      }
      delay=window.setTimeout(async()=>{
        const active=request=new AbortController();
        try{
          const res=await fetch('/api/site/items/'+item.id+'/preview/'+key,
            {cache:'no-store',signal:AbortSignal.any([active.signal,AbortSignal.timeout(4000)])});
          if(!res.ok){if(!active.signal.aborted)close();return;}
          const article=await res.json() as ReferenceArticle;
          if(!active.signal.aborted&&anchor.isConnected&&item.references.outgoing.some(row=>row.id===article.id)){
            setPreview({anchor,article,pointer});
          }
        }catch{
          // An unverified or unavailable target keeps its ordinary publisher link.
          if(!active.signal.aborted)close();
        }
      },mouse?280:0);
    }
    const enter=(event:MouseEvent|FocusEvent)=>{
      if(popup.current?.contains(event.target as Node)){clearTimeout(leave);return;}
      const link=event.target instanceof Element?event.target.closest('a'):null;
      if(link instanceof HTMLAnchorElement&&keys.has(link)){
        if(event instanceof MouseEvent){
          if(!event.buttons&&!popup.current?.contains(document.activeElement))open(link,event);
        }else if(tabbing||link.matches(':focus-visible')&&!link.hasAttribute('data-citation'))open(link);
      }else if(event instanceof FocusEvent&&current&&!current.matches(':hover')&&!popup.current?.matches(':hover'))close();
    };
    const track=(event:MouseEvent)=>{
      if(pointer&&current?.contains(event.target as Node)&&!popup.current)pointer={x:event.clientX,y:event.clientY};
    };
    const exit=(event:MouseEvent|FocusEvent)=>{
      if(!current||!inside(event.target)||inside(event.relatedTarget))return;
      clearTimeout(leave);
      leave=window.setTimeout(()=>{
        if(!inside(document.activeElement)&&!current?.matches(':hover')&&!popup.current?.matches(':hover'))close();
      },180);
    };
    const keydown=(event:KeyboardEvent)=>{
      tabbing=event.key==='Tab';
      if(!current)return;
      const panel=popup.current;
      if(event.key==='Escape'){
        event.preventDefault();
        if(panel?.contains(document.activeElement))current.focus({preventScroll:true});
        close();return;
      }
      if(event.key!=='Tab'||!panel)return;
      const links=panel.querySelectorAll('a');
      if(!event.shiftKey&&document.activeElement===current){
        event.preventDefault();links[0]?.focus();
      }else if(event.shiftKey&&document.activeElement===links[0]){
        event.preventDefault();current.focus({preventScroll:true});
      }else if(!event.shiftKey&&document.activeElement===links[1]){
        // Resume native tab order immediately after the original anchor.
        current.focus({preventScroll:true});close();
      }
    };
    const keyup=()=>{tabbing=false;};
    const outside=(event:Event)=>{if(current&&!popup.current?.contains(event.target as Node))close();};
    const scroll=(event:Event)=>{if(!scrollingToFocus)outside(event);};
    document.addEventListener('mouseover',enter);document.addEventListener('mouseout',exit);root.addEventListener('mousemove',track);
    document.addEventListener('focusin',enter);document.addEventListener('focusout',exit);
    document.addEventListener('keydown',keydown,true);document.addEventListener('keyup',keyup);document.addEventListener('pointerdown',outside);
    document.addEventListener('selectionchange',selection);document.addEventListener('visibilitychange',close);
    document.addEventListener('scroll',scroll,true);window.addEventListener('resize',close);
    return ()=>{
      close();document.removeEventListener('mouseover',enter);document.removeEventListener('mouseout',exit);root.removeEventListener('mousemove',track);
      document.removeEventListener('focusin',enter);document.removeEventListener('focusout',exit);
      document.removeEventListener('keydown',keydown,true);document.removeEventListener('keyup',keyup);document.removeEventListener('pointerdown',outside);
      document.removeEventListener('selectionchange',selection);document.removeEventListener('visibilitychange',close);
      document.removeEventListener('scroll',scroll,true);window.removeEventListener('resize',close);
    };
  },[body,item.id,item.references]);
  useLayoutEffect(()=>{
    if(!preview||!popup.current)return;
    const panel=popup.current,{anchor,pointer}=preview;
    // A wrapped inline link's bounding box also covers the blank gap between its two ends.
    const lines=[...anchor.getClientRects()].filter(r=>r.width&&r.height&&r.bottom>0&&r.top<innerHeight);
    const hovered=pointer&&lines.find(r=>r.left<=pointer.x&&pointer.x<=r.right&&r.top<=pointer.y&&pointer.y<=r.bottom);
    const rect=hovered??lines[0]??anchor.getBoundingClientRect();
    const {width,height}=panel.getBoundingClientRect();
    const above=rect.bottom+height+20>innerHeight&&rect.top>innerHeight-rect.bottom;
    const top=above?rect.top-height-8:rect.bottom+8;
    const left=pointer?Math.max(rect.left,pointer.x-56):rect.left;
    panel.style.left=Math.max(12,Math.min(innerWidth-width-12,left))+'px';
    panel.style.top=Math.max(12,Math.min(innerHeight-height-12,top))+'px';
  },[preview]);
  if(!preview)return null;
  const {article,anchor}=preview;
  const date=article.publishedAt??article.discoveredAt;
  return createPortal(<div role="region" aria-label="站内文章预览" className="article-link-preview" ref={popup}>
    <strong>{article.title}</strong>
    <div>{article.source} · <time dateTime={date}>{article.publishedAt?'':'收录于 '}{readerDate(date)}</time></div>
    <nav aria-label="阅读链接">
      <Link to={'/items/'+article.id} state={listReturn?{returnToList:listReturn}:undefined}>站内阅读</Link>
      <a href={anchor.href} target="_blank" rel="noreferrer">打开原文<IconExternal size={14}/></a>
    </nav>
  </div>,document.body);
}
