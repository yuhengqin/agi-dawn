import {lazy,Suspense,useEffect,useLayoutEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import type {ArticlePassages,RecommendationStatus} from '@agidawn/web/modules';
import {Link,useBlocker,useLocation} from "react-router";
import {IconDoc} from "../../../apps/web/app/components/icons.tsx";
import {onDownloadDeparture} from "./download-departure.ts";
import {OwnerRequestError,hasOwnerSession,OWNER_SESSION_ENDED,ownerRequest,ownerDownload} from "../client.ts";
import type {ReaderState,ReaderNote,PersonalReading,ReadArticles} from "../contracts.ts";
import {libraryReturn,withLibrarySearch} from "../library-navigation.ts";
import NoteWindow,{type NoteWindowMode} from "./NoteWindow.tsx";
import "./notes.css";
const button="min-h-11 rounded-control border border-line px-4 text-sm hover:bg-bg-sunk disabled:opacity-50";
const PassageTools=lazy(()=>import('./PassageTools.tsx'));
const NoteMarkdown=lazy(()=>import('./NoteMarkdown.tsx'));
const DeleteArticle=lazy(()=>import('./DeleteArticle.tsx'));
export default function OwnerTools({articleId,initial,headerActions,libraryReturnSearch="",passages,recommendations,classificationDirty=false}:{articleId:string;initial?:PersonalReading;headerActions?:HTMLElement|null;libraryReturnSearch?:string;passages?:ArticlePassages;recommendations?:RecommendationStatus;classificationDirty?:boolean}) {
  const [saved,setSaved]=useState<{state:ReaderState;note:ReaderNote}|null>(null),[draft,setDraft]=useState(""),[message,setMessage]=useState(""),[error,setError]=useState("");
  const [checking,setChecking]=useState(true),[busy,setBusy]=useState(false),[serverNote,setServerNote]=useState<string|null>(null);
  const [passageDirty,setPassageDirty]=useState(false);
  const [windowMode,setWindowMode]=useState<NoteWindowMode|"closed">("closed");
  const [view,setView]=useState<"read"|"edit">("read");
  const articleNote=useRef<HTMLTextAreaElement>(null);
  const focusEditor=useRef(false),openerRef=useRef<HTMLElement|null>(null),hashHandled=useRef("");
  const location=useLocation();
  const base="/api/admin/reader/articles/"+articleId;
  const downloadUrl=useRef<string|null>(null),generation=useRef(0);
  const savedRef=useRef(saved);savedRef.current=saved;
  const invalidateDownload=()=>{generation.current++;if(downloadUrl.current){URL.revokeObjectURL(downloadUrl.current);downloadUrl.current=null;}};
  const clear=()=>{
    invalidateDownload();savedRef.current=null;setSaved(null);setDraft('');setServerNote(null);setMessage('');setError('');
    setWindowMode("closed");setView("read");focusEditor.current=false;openerRef.current=null;hashHandled.current="";
  };
  const dirty=!!saved&&draft!==saved.note.text;
  const unsaved=dirty||passageDirty||classificationDirty;
  const departing = useRef(false), hasDraft = useRef(unsaved);
  hasDraft.current = unsaved;
  useEffect(() => {
    const unsubscribe = onDownloadDeparture(invalidateDownload, () => {
      // Decide before submitting so cancelling the logout leaves future downloads available.
      if (hasDraft.current && !window.confirm("当前修改尚未保存，确定放弃并退出登录？")) return false;
      departing.current = true;
    });
    return () => { unsubscribe(); invalidateDownload(); };
  }, [articleId]);
  const blocker=useBlocker(({currentLocation,nextLocation})=>unsaved&&(currentLocation.pathname!==nextLocation.pathname||currentLocation.search!==nextLocation.search));
  useEffect(()=>{if(blocker.state==='blocked'){if(!unsaved||window.confirm(classificationDirty?'当前修改尚未保存，确定放弃并离开？':'笔记尚未保存，确定放弃草稿并离开？'))blocker.proceed();else blocker.reset();}},[blocker,unsaved,classificationDirty]);
  useEffect(()=>{if(!unsaved)return;const protect=(event:BeforeUnloadEvent)=>{if(departing.current)return;event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',protect);return()=>window.removeEventListener('beforeunload',protect);},[unsaved]);
  useEffect(()=>{
    let active=true;const abort=new AbortController();
    let loading:Promise<{state:ReaderState;note:ReaderNote}>|null=null;
    const read=()=>loading??=(ownerRequest<PersonalReading>(base+"?view=personal",'GET',undefined,{signal:abort.signal}).finally(()=>{loading=null;}));
    const accept=(value:{state:ReaderState;note:ReaderNote},started:number)=>{
      if(!active||started!==generation.current||savedRef.current)return;
      savedRef.current=value;setSaved(value);setDraft(value.note.text);
    };
    clear();setChecking(true);const started=generation.current;
    if (initial) { accept(initial, started); setChecking(false); }
    else hasOwnerSession().then(async authenticated=>authenticated&&active?read():null).then(value=>{if(value)accept(value,started);}).catch(error=>{if(active&&!(error instanceof OwnerRequestError&&error.status===401))setError("私人空间暂不可用");}).finally(()=>{if(active)setChecking(false);});
    const verify=async()=>{if(document.visibilityState==="hidden")return;setChecking(true);const checkingGeneration=generation.current;try{if(!await hasOwnerSession(true)){if(active)clear();}else if(active&&!savedRef.current)accept(await read(),checkingGeneration);}catch(error){if(active&&error instanceof OwnerRequestError&&error.status===401)clear();}finally{if(active)setChecking(false);}};
    const expired=()=>{if(active){clear();setChecking(false);}};window.addEventListener(OWNER_SESSION_ENDED,expired);
    window.addEventListener("focus",verify);window.addEventListener("pageshow",verify);document.addEventListener("visibilitychange",verify);
    return()=>{active=false;abort.abort();window.removeEventListener(OWNER_SESSION_ENDED,expired);window.removeEventListener("focus",verify);window.removeEventListener("pageshow",verify);document.removeEventListener("visibilitychange",verify);};
  },[base]);
  const ids=recommendations?.ids,updateRead=recommendations?.update,authenticated=!!saved;
  useLayoutEffect(()=>{
    if(!ids||!updateRead)return;
    if(checking||!authenticated){updateRead(checking?undefined:null);return;}
    const abort=new AbortController();
    const ended=()=>{abort.abort();updateRead(null);};
    window.addEventListener(OWNER_SESSION_ENDED,ended);
    void ownerRequest<ReadArticles>('/api/admin/reader/read-status?'+new URLSearchParams({ids}),'GET',undefined,{signal:abort.signal})
      .then(result=>{if(!abort.signal.aborted)updateRead(result.read);})
      .catch(()=>{if(!abort.signal.aborted)updateRead(null);});
    return ()=>{abort.abort();window.removeEventListener(OWNER_SESSION_ENDED,ended);};
  },[ids,updateRead,checking,authenticated]);
  useEffect(()=>{
    if(!saved||checking)return;
    if(location.hash==="#note-editor"&&hashHandled.current!==articleId+":"+location.key){
      hashHandled.current=articleId+":"+location.key;
      setView("edit");
      setWindowMode(prev=>(prev==="closed"||prev==="minimized"?"normal":prev));
      focusEditor.current=true;
    }
  },[saved,checking,location.hash,location.key,articleId]);
  // Focus before paint so a new selection in the article survives opening the editor.
  useLayoutEffect(()=>{
    if((windowMode==="normal"||windowMode==="maximized")&&view==="edit"&&focusEditor.current){
      focusEditor.current=false;
      articleNote.current?.focus({preventScroll:true});
    }
  },[windowMode,view]);
  const command=async(work:()=>Promise<void>)=>{
    setBusy(true);setError("");setMessage("");
    try{await work();}catch(error){if(error instanceof OwnerRequestError&&error.status===401)clear();
      else setError(error instanceof OwnerRequestError&&error.status===409?"保存冲突：草稿已保留，请载入服务端版本对照后再保存。":error instanceof Error?error.message:"请求失败");}
    finally{setBusy(false);}
  };
  const openWindow=(targetView?:"read"|"edit",focus=false)=>{
    if(windowMode==="closed"){
      openerRef.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    }
    const nextView=targetView??(saved?.note.text.trim()&&!dirty?"read":"edit");
    if(nextView==="edit"&&(focus||targetView===undefined||targetView==="edit")){
      focusEditor.current=true;
    }
    setView(nextView);
    setWindowMode(prev=>(prev==="closed"||prev==="minimized"?"normal":prev));
  };
  const closeWindow=()=>{
    setWindowMode("closed");
    focusEditor.current=false;
    const target=openerRef.current;
    openerRef.current=null;
    if(target&&target!==document.body&&target.isConnected)target.focus({preventScroll:true});
  };
  const selectionTools=passages&&<Suspense fallback={null}><PassageTools key={passages.bodyKey+Boolean(saved)} articleId={articleId} {...passages}
    base={base+'/annotations'} owner={!!saved} checking={checking} onDirtyChange={setPassageDirty}
    onArticleNote={()=>openWindow(undefined,true)}/></Suspense>;
  if(!saved||checking)return <>{selectionTools}</>;
  const state=saved.state;
  const articleHref=withLibrarySearch("/admin/reader/articles/"+articleId,libraryReturnSearch);
  const saveNote=()=>command(async()=>{
    const note=await ownerRequest<ReaderNote>(base+"/note","PUT",{expectedVersion:saved.note.version,text:draft});
    setSaved({...saved,note});setServerNote(null);setMessage("笔记已保存");setView("read");
  });
  const loadServerNote=()=>command(async()=>{
    const fresh=await ownerRequest<PersonalReading>(base+"?view=personal");
    setSaved(fresh);setServerNote(fresh.note.text);setMessage("已载入服务端版本，当前草稿保持不变。");
  });
  const exportNote=()=>command(async()=>{
    if(departing.current)return;
    const started=generation.current,blob=await ownerDownload(base+'/note.md');
    if(started!==generation.current)return;
    if(downloadUrl.current)URL.revokeObjectURL(downloadUrl.current);
    downloadUrl.current=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=downloadUrl.current;
    link.download='reading-note-'+articleId.replace(/[^\w-]/g,'_')+'.md';
    link.click();
    setMessage('已导出服务端保存的笔记');
  });
  const cancelEdit=()=>{
    if(dirty&&!window.confirm("放弃未保存的修改？"))return;
    setDraft(saved.note.text);setServerNote(null);setError("");setMessage("");setView("read");
  };
  const windowOpen=windowMode!=="closed"&&windowMode!=="minimized";
  const hasSavedNote=saved.note.text.trim().length>0;
  return <>{selectionTools}
    {headerActions&&createPortal(<Suspense fallback={null}>
      <DeleteArticle articleId={articleId} unsaved={unsaved} busy={busy}/>
    </Suspense>,headerActions)}
    {passages?.actionHost&&createPortal(
      <button type="button" className="floating-tool-button" title={dirty?"整篇笔记（未保存）":"整篇笔记"}
        aria-label={dirty?"打开整篇笔记（未保存）":"打开整篇笔记"} aria-haspopup="dialog" onClick={()=>openWindow(undefined,true)}>
        <IconDoc size={20}/>
      </button>,
      passages.actionHost,
    )}
    {!passages?.actionHost&&windowMode==="closed"&&createPortal(
      <button type="button" className="note-floating-trigger" aria-label={dirty?"打开整篇笔记（未保存）":"打开整篇笔记"} aria-haspopup="dialog" onClick={()=>openWindow(undefined,true)}>
        <IconDoc size={17}/><span>{dirty?"整篇笔记（未保存）":"整篇笔记"}</span>
      </button>,
      document.body,
    )}
    {windowMode!=="closed"&&<NoteWindow
      mode={windowMode}
      title="整篇笔记"
      dirty={dirty}
      hasFloatingTools={!!passages?.actionHost}
      onModeChange={setWindowMode}
      onClose={closeWindow}
      headerExtra={<div className="note-window-tabs" role="group" aria-label="笔记模式">
        <button type="button" aria-pressed={view==="read"} onClick={()=>setView("read")}>阅读</button>
        <button type="button" aria-pressed={view==="edit"} onClick={()=>{focusEditor.current=true;setView("edit");}}>编辑</button>
      </div>}
      footer={view==="read"?<>
        <button type="button" className="note-window-btn primary" disabled={busy} onClick={()=>{focusEditor.current=true;setView("edit");}}>编辑笔记</button>
        {dirty&&<button type="button" className="note-window-btn" disabled={busy} onClick={saveNote}>保存笔记</button>}
        <button type="button" className="note-window-btn" disabled={busy} onClick={exportNote}>导出整篇笔记 Markdown</button>
      </>:<>
        <button type="button" className="note-window-btn primary" disabled={busy} onClick={saveNote}>保存笔记</button>
        <button type="button" className="note-window-btn" disabled={busy} onClick={cancelEdit}>取消编辑</button>
        <button type="button" className="note-window-btn" disabled={busy} onClick={loadServerNote}>载入服务端版本</button>
        <button type="button" className="note-window-btn" disabled={busy} onClick={exportNote}>导出整篇笔记 Markdown</button>
      </>}
    >
      {view==="read"?<>
        {dirty&&<p className="text-sm text-amber-ink">正在预览未保存的草稿</p>}
        {draft.trim()?<Suspense fallback={<p className="text-sm text-ink-3">正在加载排版…</p>}><NoteMarkdown text={draft}/></Suspense>:<p className="text-sm text-ink-3">还没有整篇笔记。</p>}
        {dirty&&<p className="text-sm text-ink-3">仅导出已保存笔记，当前草稿不会写入文件。</p>}
        {error&&<p role="alert" className="text-sm text-hot">{error}</p>}
        {message&&<p role="status" className="text-sm text-ink-3">{message}</p>}
      </>:<>
        <label className="note-window-field"><span>整篇笔记</span>
          <textarea ref={articleNote} className="note-window-textarea" maxLength={20000} value={draft} onChange={event=>setDraft(event.target.value)}/>
        </label>
        {dirty&&<p className="text-sm text-ink-3">笔记尚未保存</p>}
        {dirty&&<p className="text-sm text-ink-3">仅导出已保存笔记，当前草稿不会写入文件。</p>}
        {error&&<p role="alert" className="text-sm text-hot">{error}</p>}
        {message&&<p role="status" className="text-sm text-ink-3">{message}</p>}
        {serverNote!==null&&<div className="rounded-control border border-line bg-bg-sunk p-3">
          <h3 className="text-sm font-medium">服务端笔记</h3>
          <p className="my-2 whitespace-pre-wrap text-sm text-ink-3">{serverNote||"（空）"}</p>
          <button type="button" className="note-window-btn" onClick={()=>setDraft(serverNote)}>采用服务端笔记</button>
        </div>}
      </>}
    </NoteWindow>}
    <section id="private-tools" tabIndex={-1} aria-label="站主私人阅读" className="my-8 border-y border-line py-5">
      <div className="mb-4 flex flex-wrap items-center gap-3"><h2 className="mr-auto text-lg font-semibold">私人阅读</h2><Link state={libraryReturn(location.state)} to={"/admin/reader"+libraryReturnSearch} className="text-sm text-accent">私人书库</Link>{!location.pathname.startsWith("/admin/reader/")&&<Link to={articleHref} className="text-sm text-accent">私人阅读全文</Link>}</div>
      {passages&&<div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="text-ink-3">在书库中检索本文标题</span>
        <Link className="article-tool-link" to={'/admin/reader/research?article='+articleId} state={{research:'articles'}}>查找相似段落</Link>
        <Link className="article-tool-link" to={'/admin/reader/research?article='+articleId} state={{research:'notes'}}>查找相关笔记</Link>
      </div>}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button className={button} disabled={busy} aria-pressed={state.starred} onClick={()=>command(async()=>{const next=await ownerRequest<ReaderState>(base+"/state","PATCH",{expectedVersion:state.version,starred:!state.starred});setSaved({...saved,state:next});})}>{state.starred?"取消收藏":"收藏文章"}</button>
        <label>阅读状态 <select aria-label="阅读状态" className={button} disabled={busy} value={state.status} onChange={event=>{const status=event.target.value;void command(async()=>{const next=await ownerRequest<ReaderState>(base+"/state","PATCH",{expectedVersion:state.version,status});setSaved({...saved,state:next});});}}>
          <option value="to-read">待读</option><option value="reading">在读</option><option value="read">已读</option></select></label>
      </div>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-sm font-medium">整篇笔记</h3>
          {dirty&&<span className="text-sm text-amber-ink">笔记尚未保存</span>}
        </div>
        {hasSavedNote?<Suspense fallback={<p className="text-sm text-ink-3">正在加载排版…</p>}><NoteMarkdown text={saved.note.text}/></Suspense>:<p className="text-sm text-ink-3">还没有整篇笔记。</p>}
        <div className="flex flex-wrap gap-3">
          {hasSavedNote&&<button type="button" className={button} disabled={busy} onClick={()=>openWindow(dirty?"edit":"read",dirty)}>打开笔记窗口</button>}
          <button type="button" className={button} disabled={busy} onClick={()=>openWindow("edit",true)}>编辑笔记</button>
          <button type="button" className={button} disabled={busy} onClick={exportNote}>导出整篇笔记 Markdown</button>
        </div>
        {!windowOpen&&dirty&&<p className="text-sm text-ink-3">仅导出已保存笔记，当前草稿不会写入文件。</p>}
        {!windowOpen&&error&&<p role="alert" className="text-sm text-hot">{error}</p>}
        {!windowOpen&&message&&<p role="status" className="text-sm text-ink-3">{message}</p>}
      </div>
    </section>
  </>;
}
