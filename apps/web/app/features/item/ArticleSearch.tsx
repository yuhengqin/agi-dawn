import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {useLocation} from 'react-router';
import {keywordError,matchRanges,searchWords} from '@agidawn/contracts/search';
import type {ReaderItemDetail} from '@agidawn/contracts/site';
import {IconChevronDown,IconChevronUp} from '../../components/icons';
import {revealRangeHorizontally} from '../../lib/reading-position';

const fields={title:'标题',summary:'摘要',source:'来源',topic:'主题',body:'正文'};
const blocks='address,article,aside,blockquote,br,caption,dd,details,div,dl,dt,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,summary,table,tbody,td,tfoot,th,thead,tr,ul,[data-parallel]';
const excluded='[hidden],[aria-hidden="true"],button,script,style,svg,.code-block-head,.code-block-lines,.passage-margin-rail';

/** Keep inline markup continuous, but never join words across block boundaries or toolbars. */
function textMatches(root:HTMLElement,words:string[]):Range[]{
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT,{acceptNode:node=>node instanceof Element&&node.matches(excluded)?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});
  const nodes:Array<{node:Text;start:number;end:number}>=[];
  let text='',previousBlock:Element|null=null;
  for(let node=walker.nextNode();node;node=walker.nextNode()){
    if(node instanceof Element){if(node.matches(blocks))text+=' ';continue;}
    const parent=node.parentElement;if(!parent)continue;
    const block=parent.closest(blocks);
    if(block!==previousBlock)text+=' ';
    previousBlock=block;
    const start=text.length;text+=node.textContent??'';nodes.push({node:node as Text,start,end:text.length});
  }
  return matchRanges(text,words).flatMap(match=>{
    const first=nodes.find(node=>node.end>match.start),last=nodes.find(node=>node.end>=match.end);
    if(!first||!last)return [];
    const range=document.createRange();range.setStart(first.node,match.start-first.start);range.setEnd(last.node,match.end-last.start);return [range];
  });
}

export function ArticleSearch({item,onNavigate}:{item:ReaderItemDetail;onNavigate:()=>void}){
  const location=useLocation(),params=new URLSearchParams(location.search),raw=params.get('q')??'';
  const query=keywordError(raw)?'':raw.trim();
  const originalFields=[...new Set(params.getAll('match').slice(0,10)
    .filter(hint=>/^(title|summary|body):original$/.test(hint)).map(hint=>hint.split(':')[0] as 'title'|'summary'|'body')
    .filter(field=>field==='body'?item.body?.language==='translation':!!item.metadataTranslation?.[field]))];
  const otherLanguage=originalFields.length>0;
  const panel=useRef<HTMLElement>(null),ranges=useRef<Range[]>([]),[count,setCount]=useState<number|null>(null);
  const [activeIndex,setActiveIndex]=useState<number|null>(null);
  const [allWordsVisible,setAllWordsVisible]=useState(false);
  const [hidden,setHidden]=useState(false);
  const [revision,setRevision]=useState(0);
  const [stuck,setStuck]=useState(false);
  const sticky=!!count;
  useLayoutEffect(()=>{
    setActiveIndex(null);
    setHidden(false);
    CSS.highlights?.delete('article-search-current');
  },[query,item.id]);
  useLayoutEffect(()=>{
    const node=panel.current,scope=node?.closest<HTMLElement>('.public-article-reading');
    if(!node||!scope||!sticky){scope?.style.removeProperty('--article-search-h');setStuck(false);return;}
    const measure=()=>scope.style.setProperty('--article-search-h',`${Math.round(node.getBoundingClientRect().height)}px`);
    measure();
    const observer=new ResizeObserver(measure);observer.observe(node);
    return()=>{observer.disconnect();scope.style.removeProperty('--article-search-h');};
  },[sticky,query,item.id]);
  useEffect(()=>{
    const node=panel.current;if(!node||!sticky){setStuck(false);return;}
    const onScroll=()=>{
      const barTop=parseFloat(getComputedStyle(node).top)||0;
      setStuck(window.scrollY>0&&node.getBoundingClientRect().top<=barTop+1);
    };
    onScroll();
    window.addEventListener('scroll',onScroll,{passive:true});
    window.addEventListener('resize',onScroll);
    return()=>{window.removeEventListener('scroll',onScroll);window.removeEventListener('resize',onScroll);};
  },[sticky,query,item.id]);
  // Mark mounted content before paint; the controls below reserve their space for history restoration.
  useLayoutEffect(()=>{
    const root=panel.current?.closest('article');if(!root)return;
    if(hidden)return;
    ranges.current=[];setCount(null);setAllWordsVisible(false);
    const words=searchWords(query);
    if(!words.length)return;
    const contents=[...root.querySelectorAll<HTMLElement>('[data-search-content]')];
    const update=()=>{
      const nextRanges=contents.flatMap(content=>textMatches(content,words));
      ranges.current=nextRanges;
      setCount(nextRanges.length);
      const visible=nextRanges.filter(range=>range.getClientRects().length>0);
      setAllWordsVisible(nextRanges.length>0&&words.every(word=>visible.some(range=>matchRanges(range.toString(),[word]).length>0)));
      setRevision(value=>value+1);
      if(CSS.highlights&&typeof Highlight!=='undefined')CSS.highlights.set('article-search',new Highlight(...nextRanges));
    };
    update();
    // Lazy syntax colouring replaces text nodes. Collapsing code also changes what can be located.
    const observer=new MutationObserver(update);
    for(const content of contents)observer.observe(content,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden']});
    return()=>{observer.disconnect();ranges.current=[];CSS.highlights?.delete('article-search');CSS.highlights?.delete('article-search-current');};
  },[query,item,hidden]);
  useLayoutEffect(()=>{
    if(hidden||activeIndex===null){CSS.highlights?.delete('article-search-current');return;}
    const visible=ranges.current.filter(range=>range.getClientRects().length>0);
    if(!visible.length){setActiveIndex(null);CSS.highlights?.delete('article-search-current');return;}
    if(activeIndex>=visible.length){setActiveIndex(visible.length-1);return;}
    if(CSS.highlights&&typeof Highlight!=='undefined')CSS.highlights.set('article-search-current',new Highlight(visible[activeIndex]!));
  },[activeIndex,revision,query,item,hidden]);
  if(!query)return null;
  const locateAt=(index:number,focusTarget:boolean)=>{
    const visible=ranges.current.filter(range=>range.getClientRects().length>0);if(!visible.length)return;
    const next=((index%visible.length)+visible.length)%visible.length;
    const range=visible[next]!;
    setActiveIndex(next);
    if(CSS.highlights&&typeof Highlight!=='undefined')CSS.highlights.set('article-search-current',new Highlight(range));
    onNavigate();
    const target=range.startContainer.parentElement;
    if(focusTarget){
      if(target&&target.tabIndex<0&&!target.hasAttribute('tabindex'))target.setAttribute('tabindex','-1');
      target?.focus({preventScroll:true});
    }
    revealRangeHorizontally(range,panel.current?.closest('article'));
    const scope=panel.current?.closest<HTMLElement>('.public-article-reading');
    const toolbar=scope?.querySelector<HTMLElement>('.article-reading-toolbar');
    const barBottom=sticky&&panel.current?(parseFloat(getComputedStyle(panel.current).top)||0)+panel.current.getBoundingClientRect().height:0;
    const toolbarHeight=toolbar&&getComputedStyle(toolbar).display!=='none'?toolbar.getBoundingClientRect().height:0;
    const toolbarTop=toolbarHeight>0&&toolbar?(parseFloat(getComputedStyle(toolbar).top)||0):0;
    const stickyBottom=Math.max(barBottom+toolbarHeight,toolbarTop+toolbarHeight);
    const targetOffset=Math.max(window.innerHeight/4,stickyBottom+24);
    window.scrollTo({top:Math.max(0,window.scrollY+range.getBoundingClientRect().top-targetOffset),behavior:'instant'});
  };
  return <section ref={panel} className="article-search-context" data-sticky={sticky?'true':undefined} data-stuck={stuck?'true':undefined} aria-label="搜索定位" data-reading-controls>
    <div className="article-search-row flex flex-wrap items-center gap-x-4 gap-y-1"><span>搜索：<strong>{query}</strong></span>
      {!hidden&&<span role="status" className="min-w-[12em]">{count===null?'正在查找…':count?`当前页面 ${count} 处匹配`:'当前页面未找到关键词'}</span>}
      {!hidden&&!!count&&<span className="article-search-controls inline-flex flex-wrap items-center gap-2">
        {(activeIndex===null||count===1)&&<button type="button" onClick={()=>locateAt(0,true)}>定位到首处匹配</button>}
        {count>1&&<span className="article-search-stepper inline-flex items-center gap-1">
          <button type="button" className="article-search-step" aria-label="上一处匹配" title="上一处匹配" onClick={()=>locateAt((activeIndex??0)-1,false)}><IconChevronUp size={15}/></button>
          {activeIndex!==null&&<span className="article-search-counter tabular-nums" aria-live="polite">{activeIndex+1} / {count}</span>}
          <button type="button" className="article-search-step" aria-label="下一处匹配" title="下一处匹配" onClick={()=>locateAt((activeIndex??-1)+1,false)}><IconChevronDown size={15}/></button>
        </span>}
      </span>}
      {(hidden||!!count)&&<button type="button" className="article-search-clear" onClick={()=>{
        if(!hidden){CSS.highlights?.delete('article-search');CSS.highlights?.delete('article-search-current');setActiveIndex(null);}
        setHidden(!hidden);
      }}>{hidden?'显示高亮':'隐藏高亮'}</button>}
    </div>
    {!hidden&&otherLanguage&&!allWordsVisible&&<>
      <p>搜索结果命中{originalFields.map(field=>fields[field]+'原文').join('、')}；当前显示中文译文。</p>
      <p><a href={item.links.original} target="_blank" rel="noreferrer" aria-label="打开搜索命中的原文">打开原文查找“{query}”</a></p>
    </>}
  </section>;
}
