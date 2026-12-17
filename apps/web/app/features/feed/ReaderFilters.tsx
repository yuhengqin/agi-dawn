import {useEffect,useLayoutEffect,useRef,useState,type Ref} from "react";
import {keywordError} from "@agidawn/contracts/search";
import {flushSync} from 'react-dom';
import {Form,Link,useLocation,useNavigate,useNavigation,useNavigationType,useSubmit} from "react-router";
import type {ReaderPageData} from "./reader.server";
import {readerLink} from "./ReaderNavigation";
import {ReaderDatePicker,dateRangeLabel} from "./ReaderDatePicker";
import {IconSearch,IconChevronDown} from "../../components/icons";
import {addRecentSearch,clearRecentSearches,restoreRecentSearches,useRecentSearches} from "../../lib/local-state";
import {useReaderQuery,useEditReaderQuery} from './useReaderQuery';

export function PreservedFilters({query,except}:{query:Record<string,string>;except:string[]}){
  const target=useReaderQuery(query);
  return Object.entries(target).filter(([key])=>key!=='page'&&!except.includes(key)).map(([key,value])=><input key={key} type="hidden" name={key} value={value}/>);
}

export function ReaderSearch({query}:{query:Record<string,string>}){
  const location=useLocation(),navigate=useNavigate(),navigation=useNavigation(),navigationType=useNavigationType();
  const initial=new URLSearchParams(location.search).get('q')??query.q??'';
  const previousQuery=useRef(query.q);
  const [draft,setDraft]=useState(initial),[focused,setFocused]=useState(false),[recentOpen,setRecentOpen]=useState(false);
  const recentSearches=useRecentSearches();
  const editQuery=useEditReaderQuery();
  const [storageError,setStorageError]=useState("");
  const [cleared,setCleared]=useState<string[]>([]);
  useEffect(()=>{if(!recentOpen&&!storageError)setCleared(previous=>previous.length?[]:previous);},[recentOpen,storageError]);
  const container=useRef<HTMLDivElement>(null),input=useRef<HTMLInputElement>(null),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const composing=useRef(false),submitted=useRef<string|null>(null),editedFor=useRef<string|null>(null),suppressOpenOnFocus=useRef(false);
  const target=useReaderQuery(query),latestQuery=useRef(target);
  const pending=navigation.location?.pathname==='/'&&navigation.location.search!==location.search?navigation.location.search:null;
  const [announced,setAnnounced]=useState<string|null>(null);
  useEffect(()=>{
    if(pending===null){setAnnounced(null);return;}
    const timer=setTimeout(()=>setAnnounced(pending),300);
    return()=>clearTimeout(timer);
  },[pending]);
  const pendingWord=pending===null?'':new URLSearchParams(pending).get('q');
  const feedback=pending!==null&&announced===pending?(pendingWord?`正在搜索“${pendingWord}”…`:'正在更新结果…'):'';
  useLayoutEffect(()=>{latestQuery.current=target;},[target]);
  const cancel=()=>{clearTimeout(timer.current);timer.current=undefined;};
  const search=(value:string,replace:boolean)=>{
    cancel();
    if(keywordError(value)){editQuery(null);return;}
    editedFor.current=null;const href=readerLink(latestQuery.current,{q:value.trim()||null});
    if(href===location.pathname+location.search&&navigation.state==='idle'){
      if(!replace)window.scrollTo({top:0,behavior:'instant'});
      return;
    }
    // A debounced navigation runs outside a discrete input event; update sibling forms before the next change.
    submitted.current=href;void navigate(href,{replace,flushSync:true});
  };
  useLayoutEffect(()=>{
    // A reader may have already edited the server-rendered input before React attached.
    const value=input.current?.value;
    if(value!==undefined&&value!==initial){
      editedFor.current=location.key;setDraft(value);
      if(!keywordError(value))editQuery({key:location.key,value:value.trim()});
    }
  },[]);
  useLayoutEffect(()=>{
    const ownSearch=navigationType!=='POP'&&submitted.current===location.pathname+location.search;
    const keepInvalid=navigationType!=="POP" && !location.state?.clearFilters &&
      (location.search!==""||location.state?.filterChange) && previousQuery.current===query.q && !!keywordError(draft);
    previousQuery.current=query.q;
    submitted.current=null;
    // Only edits made for this history entry survive its response, even when URLs are identical.
    if(editedFor.current===location.key)return;
    editQuery(null);
    if(ownSearch||keepInvalid)return;
    cancel();editedFor.current=null;setDraft(initial);
  },[location.key]);
  useLayoutEffect(()=>{
    if(navigation.location){cancel();editedFor.current=null;}
  },[navigation.location]);
  useEffect(()=>()=>{cancel();editQuery(null);},[editQuery]);
  useLayoutEffect(()=>{
    const onKeyDown=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||event.isComposing)return;
      const modK=(event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='k';
      const target=event.target as HTMLElement|null;
      const editable=!!target?.isContentEditable||!!target?.closest('input,textarea,select');
      const slash=event.key==='/'&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&!editable;
      if(!modK&&!slash)return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    const onPointerDown=(event:PointerEvent)=>{
      if(!container.current?.contains(event.target as Node))setRecentOpen(false);
    };
    const followLink=(event:MouseEvent)=>{
      if(!timer.current||event.button||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
      const link=event.target instanceof Element?event.target.closest<HTMLAnchorElement>('a[href]'):null;
      // The filter URL already includes the draft. Stop its older timer before the router yields.
      if(link&&(!link.target||link.target==='_self')&&link.origin===window.location.origin&&link.pathname==='/'&&new URL(link.href).searchParams.get('q')===input.current?.value.trim())cancel();
    };
    document.addEventListener('keydown',onKeyDown);
    document.addEventListener('pointerdown',onPointerDown);
    document.addEventListener('click',followLink,true);
    return()=>{document.removeEventListener('keydown',onKeyDown);document.removeEventListener('pointerdown',onPointerDown);document.removeEventListener('click',followLink,true);};
  },[]);
  const changed=(value:string)=>{
    setDraft(value);editedFor.current=navigation.location?.key??location.key;cancel();if(composing.current)return;
    if(keywordError(value)){editQuery(null);return;}
    flushSync(()=>editQuery({key:editedFor.current!,value:value.trim()}));
    if(!value)search('',true);else timer.current=setTimeout(()=>search(value,true),300);
  };
  const error=keywordError(draft);
  const showRecent=recentOpen&&!draft&&(recentSearches.length>0||cleared.length>0);
  return <div ref={container} className="relative min-w-0"
    onBlur={event=>{if(!event.relatedTarget||!event.currentTarget.contains(event.relatedTarget as Node))setRecentOpen(false);}}
    onKeyDown={event=>{
      if(event.key==='Escape'&&!event.nativeEvent.isComposing&&!composing.current&&showRecent&&document.activeElement!==input.current){
        event.preventDefault();event.stopPropagation();suppressOpenOnFocus.current=true;setRecentOpen(false);input.current?.focus();
      }
    }}>
    <Form role="search" method="get" action="/" className="flex min-w-0 items-center gap-1 rounded-control border border-line bg-surface pl-3 pr-0.5 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent"
      onSubmit={event=>{event.preventDefault();if(!composing.current){const value=input.current?.value??draft;setDraft(value);search(value,false);setRecentOpen(false);if(value.trim()&&!keywordError(value))addRecentSearch(value);}}}>
      <PreservedFilters query={query} except={['q']}/>
      <input ref={input} aria-invalid={!!error} aria-describedby={error?"reader-search-error":undefined} aria-label="搜索文章" className="reader-search-input min-h-10 w-full min-w-0 bg-transparent text-base text-ink placeholder:text-ink-4 outline-none sm:text-sm" type="search" name="q" maxLength={200} value={draft} placeholder="搜索文章"
        onFocus={()=>{setFocused(true);if(suppressOpenOnFocus.current)suppressOpenOnFocus.current=false;else setRecentOpen(true);}}
        onBlur={()=>setFocused(false)}
        onClick={()=>setRecentOpen(true)}
        onKeyDown={event=>{
          if(event.key==='Escape'&&!event.nativeEvent.isComposing&&!composing.current){
            event.preventDefault();
            if(showRecent){event.stopPropagation();setRecentOpen(false);}
            else input.current?.blur();
          }
        }}
        onChange={event=>changed(event.currentTarget.value)} onCompositionStart={()=>{composing.current=true;cancel();}} onCompositionEnd={event=>{composing.current=false;changed(event.currentTarget.value);}}/>
      {!draft&&!focused&&<kbd aria-hidden="true" className="reader-search-kbd hidden lg:inline-flex">/</kbd>}
      <span role="status" aria-atomic="true" title={feedback||undefined} className={feedback?'max-w-[48%] shrink-0 truncate text-xs text-ink-3':'sr-only'}>{feedback}</span>
      {draft&&<button type="button" aria-label="清除搜索" className="min-h-10 min-w-8 text-lg text-ink-3" onClick={()=>{composing.current=false;changed('');input.current?.focus();}}>×</button>}
      <button type="submit" aria-label="搜索" title="搜索" className="grid size-11 shrink-0 place-items-center rounded-mark text-accent hover:bg-accent/10 focus-visible:outline-2 focus-visible:outline-accent"><IconSearch size={20}/></button>
    </Form>
    {error&&<p id="reader-search-error" role="alert" className="mt-1 text-sm text-hot">搜索条件未生效。{error}</p>}
    {showRecent&&<div className="reader-recent-searches" aria-label="最近搜索">
      <div className="reader-recent-searches-header">
        <span>{cleared.length?'最近搜索已清空':'最近搜索'}</span>
        {cleared.length?<button type="button" className="reader-recent-searches-clear" onMouseDown={event=>event.preventDefault()} onClick={()=>{
          if(!restoreRecentSearches(cleared)){setStorageError("未能恢复，请重试撤销。");return;}
          setStorageError("");
          setCleared([]);input.current?.focus();
        }}>撤销</button>:<button type="button" className="reader-recent-searches-clear" onMouseDown={event=>event.preventDefault()} onClick={()=>{if(!clearRecentSearches()){setStorageError("未能清空，请重试。");return;}setStorageError("");setCleared(recentSearches);input.current?.focus();}}>清空历史</button>}
      </div>
      <div className="reader-recent-searches-list">
        {storageError&&<p role="alert" className="text-sm text-hot">{storageError}</p>}
        {recentSearches.map(term=><button key={term} type="button" className="reader-recent-search-item" onMouseDown={event=>event.preventDefault()} onClick={()=>{setDraft(term);if(!keywordError(term))addRecentSearch(term);setRecentOpen(false);search(term,false);}}>{term}</button>)}
      </div>
    </div>}
  </div>;
}

export function ReaderToolbar({query,sources,datePickerTrigger}:Pick<ReaderPageData,'query'|'sources'>&{datePickerTrigger?:Ref<HTMLElement>}){
  const submit=useSubmit(),toolbar=useRef<HTMLDivElement>(null),[stuck,setStuck]=useState(false);
  const sourcePicker=useRef<HTMLSelectElement>(null),sourceHandled=useRef(false);
  function selectSource(form: HTMLFormElement, immediate: boolean) {
    const filters = new FormData(form);
    // Avoid an empty sourceId redirect, which would also discard this navigation's state.
    if (filters.get("sourceId") === "") filters.delete("sourceId");
    void submit(filters,{action:"/",method:"get",flushSync:immediate,state:{filterChange:true}});
  }
  useEffect(()=>{
    // The browser keeps a selection made before React attached the change handler.
    if(sourceHandled.current)return;
    sourceHandled.current=true;
    const picker=sourcePicker.current;
    const initial=sources.some(source=>source.id===query.sourceId)?query.sourceId:'';
    if(picker?.form&&picker.value!==initial)selectSource(picker.form,false);
  },[]);
  useEffect(()=>{
    const onScroll=()=>setStuck(window.scrollY>16);
    onScroll();
    window.addEventListener('scroll',onScroll,{passive:true});
    return()=>window.removeEventListener('scroll',onScroll);
  },[]);
  useLayoutEffect(()=>{
    const root=document.documentElement;
    const update=()=>root.style.setProperty('--reader-toolbar-height',`${toolbar.current!.getBoundingClientRect().height}px`);
    const observer=new ResizeObserver(update);observer.observe(toolbar.current!);update();
    return()=>{observer.disconnect();root.style.removeProperty('--reader-toolbar-height');};
  },[]);
  const sourceName=sources.find(source=>source.id===query.sourceId)?.name??'全部来源';
  return <div ref={toolbar} role="group" aria-label="文章检索工具" data-stuck={stuck||undefined} className="reader-toolbar grid grid-cols-1 gap-2 pt-3 sm:grid-cols-[minmax(180px,400px)_minmax(0,auto)] sm:items-center sm:justify-between sm:gap-x-6 lg:pt-0">
    <ReaderSearch query={query}/>
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-5 gap-y-1">
      <Form method="get" action="/" key={query.sourceId??''}>
        <PreservedFilters query={query} except={['sourceId']}/>
        <div className="reader-source-picker" data-active={query.sourceId?true:undefined}>
          <span aria-hidden="true">{sourceName}</span>
          <select ref={sourcePicker} aria-label="来源" name="sourceId" defaultValue={query.sourceId??''} onChange={event=>{
            sourceHandled.current=true;
            selectSource(event.currentTarget.form!,true);
          }}>
            <option value="">全部来源</option>{sources.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select>
          <IconChevronDown size={16}/>
        </div>
        <noscript><button type="submit">应用来源</button></noscript>
      </Form>
      <ReaderDatePicker query={query} triggerRef={datePickerTrigger}/>
    </div>
  </div>;
}

export function ReaderFilters({query,sources,topics,categories}:Pick<ReaderPageData,'query'|'sources'|'topics'|'categories'>){
  const target=useReaderQuery(query);
  const choices:Array<{key:string;value:string|undefined;label:string;changes:Record<string,null>}>= [
    {key:'category',value:query.category&&(categories.find(c=>c.id===query.category)?.name??query.category),label:'类别',changes:{category:null}},
    {key:'topic',value:query.topic&&(topics.find(t=>t.slug===query.topic)?.name??query.topic),label:'主题',changes:{topic:null}},
    {key:'sourceId',value:query.sourceId&&(sources.find(s=>s.id===query.sourceId)?.name??query.sourceId),label:'来源',changes:{sourceId:null}},
    {key:'q',value:query.q,label:'搜索',changes:{q:null}},
    {key:'date',value:(query.from||query.to)&&dateRangeLabel(query.from,query.to),label:'日期',changes:{from:null,to:null}},
  ];
  const filters=choices.filter(filter=>filter.value);
  if(!filters.length)return null;
  return <div aria-label="当前筛选" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line py-2 text-xs text-ink-3">
      <span>已选条件</span>{filters.map(({key,value,label,changes})=><Link key={key} state={key==="q"?undefined:{filterChange:true}} to={readerLink(target,changes)} aria-label={`移除${label}：${value}`} className="reader-filter-chip"><span className="reader-filter-label">{label}：</span><span>{value}</span><span aria-hidden="true">×</span></Link>)}
      <Link state={{clearFilters:true}} to={readerLink(target.limit?{limit:target.limit}:{},{})} className="inline-flex min-h-9 items-center underline underline-offset-4">清除全部筛选</Link>
  </div>;
}
