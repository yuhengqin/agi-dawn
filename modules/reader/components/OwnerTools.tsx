import {StatusBar} from "../../../apps/web/app/components/ui/StatusBar.tsx";
import {lazy,Suspense,useCallback,useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from "react";
import {createPortal} from "react-dom";
import type {ArticlePassages,RecommendationStatus} from '@agidawn/web/modules';
import {Link,useBlocker,useLocation} from "react-router";
import {IconArrowLeft,IconCheck,IconDoc,IconDownload,IconSave,IconSpinner} from "../../../apps/web/app/components/icons.tsx";
import {dismissToast,toast} from "../../../apps/web/app/components/ui/Toast.tsx";
import {onDownloadDeparture} from "./download-departure.ts";
import {OwnerRequestError,hasOwnerSession,OWNER_SESSION_ENDED,ownerMe,ownerRequest,ownerDownload} from "../client.ts";
import type {ReaderState,PersonalReading,ReadArticles,ReaderNote,Passage} from "../contracts.ts";
import {createArticleNote} from "./article-note.ts";
import {noteStatus,unconfirmedNote,saveTip,type NoteView} from "./note-editor.ts";
import {articleNoteLimit,openNoteDrafts} from "./note-drafts.ts";
import {libraryReturn,noteReviewHref,withLibrarySearch} from "../library-navigation.ts";
import {extractQuotedPassageHashes,formatPassageQuote,passageHash} from "./passage-text.ts";
import type {PassageWorkspaceActions,PassageWorkspaceState} from "./PassageTools.tsx";
import NoteWindow,{type NoteWindowMode} from "./NoteWindow.tsx";
import "./notes.css";
const button="min-h-11 rounded-control border border-line px-4 text-sm hover:bg-bg-sunk disabled:opacity-50";
const PassageTools=lazy(()=>import('./PassageTools.tsx'));
const NoteMarkdown=lazy(()=>import('./NoteMarkdown.tsx'));
const DeleteArticle=lazy(()=>import('./DeleteArticle.tsx'));
const initialPassageState:PassageWorkspaceState={
  count:0,dirty:false,hasRecovery:false,hasProblem:false,attention:false,status:'0 条',view:'list',comparing:false,
};
export default function OwnerTools({articleId,initial,headerActions,articleListUrl="/",libraryReturnSearch="",passages,recommendations,classificationDirty=false}:{articleId:string;initial?:PersonalReading;headerActions?:HTMLElement|null;articleListUrl?:string;libraryReturnSearch?:string;passages?:ArticlePassages;recommendations?:RecommendationStatus;classificationDirty?:boolean}) {
  const [state,setState]=useState<ReaderState|null>(null),[note,setNote]=useState<NoteView<ReaderNote>|null>(null);
  const [message,setMessage]=useState(""),[error,setError]=useState("");
  const [loadFailed,setLoadFailed]=useState(false),[retry,setRetry]=useState(0);
  const [checking,setChecking]=useState(true),[pending,setPending]=useState("");
  const busy=!!pending;
  const updatingReading=busy&&pending!=="note-export";
  const [showReadingUpdate,setShowReadingUpdate]=useState(false);
  const [exportFailed,setExportFailed]=useState(false);
  const editor=useRef<ReturnType<typeof createArticleNote>|null>(null);
  const [passageDirty,setPassageDirty]=useState(false);
  const [passageRecovery,setPassageRecovery]=useState(false);
  const [passageState,setPassageState]=useState<PassageWorkspaceState>(initialPassageState);
  const [windowMode,setWindowMode]=useState<NoteWindowMode|"closed">("closed");
  const [activeTab,setActiveTab]=useState<"article"|"passages">("article");
  const [view,setView]=useState<"read"|"edit">("read");
  const [split,setSplit]=useState(false);
  const [highlightQuote,setHighlightQuote]=useState<{hash:string;tick:number}|null>(null);
  const [focusTick,setFocusTick]=useState(0);
  const [passageHost,setPassageHost]=useState<HTMLDivElement|null>(null);
  const [passageHeaderHost,setPassageHeaderHost]=useState<HTMLDivElement|null>(null);
  const [articleJustSaved,setArticleJustSaved]=useState(false);
  const articleNote=useRef<HTMLTextAreaElement>(null);
  const readPreviewRef=useRef<HTMLDivElement>(null);
  const splitPreviewRef=useRef<HTMLDivElement>(null);
  const syncScrollLock=useRef<{source:"editor"|"preview";until:number}|null>(null);
  const caret=useRef<{start:number;end:number;scroll:number}|null>(null);
  const focusEditor=useRef(false),focusPreview=useRef(false),openerRef=useRef<HTMLElement|null>(null),hashHandled=useRef("");
  const hasOpenedTab=useRef(false),hasVisitedArticleTab=useRef(false);
  const passageActions=useRef<PassageWorkspaceActions|null>(null);
  const locateHashRef=useRef<((hash:string)=>boolean)|null>(null);
  const openAddedQuoteRef=useRef<(hash:string)=>void>(()=>{});
  const articlePanelId=useId(),passagesPanelId=useId();
  const articleTabRef=useRef<HTMLButtonElement>(null),passagesTabRef=useRef<HTMLButtonElement>(null);
  const location=useLocation();
  const base="/api/admin/reader/articles/"+articleId;
  const downloadUrl=useRef<string|null>(null),generation=useRef(0);
  const invalidateDownload=()=>{generation.current++;if(downloadUrl.current){URL.revokeObjectURL(downloadUrl.current);downloadUrl.current=null;}};
  const clear=(expired=true)=>{
    invalidateDownload();editor.current?.dispose(expired);editor.current=null;
    setExportFailed(false);setLoadFailed(false);setState(null);setNote(null);setMessage('');setError('');
    setWindowMode("closed");setActiveTab("article");setView("read");setSplit(false);setHighlightQuote(null);setPassageState(initialPassageState);
    setArticleJustSaved(false);
    focusEditor.current=false;focusPreview.current=false;caret.current=null;openerRef.current=null;hashHandled.current="";hasOpenedTab.current=false;hasVisitedArticleTab.current=false;
  };
  const handleRegisterLocateHash=useCallback((fn:((hash:string)=>boolean)|null)=>{locateHashRef.current=fn;},[]);
  const handleRegisterActions=useCallback((actions:PassageWorkspaceActions|null)=>{passageActions.current=actions;},[]);
  const handlePassageState=useCallback((next:PassageWorkspaceState)=>{setPassageState(next);},[]);
  const dirty=!!note?.dirty;
  const unsaved=dirty||passageDirty||classificationDirty;
  useEffect(()=>{
    if(!updatingReading){setShowReadingUpdate(false);return;}
    const timer=window.setTimeout(()=>setShowReadingUpdate(true),300);
    return()=>window.clearTimeout(timer);
  },[updatingReading]);
  useEffect(()=>{
    if(!articleJustSaved)return;
    const timer=window.setTimeout(()=>setArticleJustSaved(false),1500);
    return ()=>window.clearTimeout(timer);
  },[articleJustSaved]);
  const manualSaveArticle=()=>{
    const control=editor.current;
    if(!control||!dirty||note?.problem||note?.saving)return;
    control.saveNow();
  };
  const departing = useRef(false), hasDraft = useRef(unsaved);
  hasDraft.current = unsaved||!!note?.recovery||passageRecovery;
  useEffect(() => {
    const unsubscribe = onDownloadDeparture(invalidateDownload, () => {
      // Decide before submitting so cancelling the logout leaves future downloads available.
      if (hasDraft.current && !window.confirm("当前修改尚未保存，确定放弃并退出登录？")) return false;
      departing.current = true;
      clear();
    });
    return () => { unsubscribe(); invalidateDownload(); };
  }, [articleId]);
  const blocker=useBlocker(({currentLocation,nextLocation})=>unsaved&&(currentLocation.pathname!==nextLocation.pathname||currentLocation.search!==nextLocation.search));
  useEffect(()=>{
    if(blocker.state!=="blocked")return;
    if(dirty&&!note?.problem){
      if(!note?.saving)editor.current?.flush();
      return;
    }
    const warning=dirty?"文章笔记尚未保存，其他未保存的修改也可能丢失。确定离开？":
      classificationDirty?"当前修改尚未保存，确定放弃并离开？":"笔记尚未保存，确定放弃草稿并离开？";
    if(!unsaved||window.confirm(warning))blocker.proceed();
    else blocker.reset();
  },[blocker,dirty,note?.problem,note?.saving,unsaved,classificationDirty]);
  useEffect(()=>{if(!unsaved)return;const protect=(event:BeforeUnloadEvent)=>{if(departing.current)return;editor.current?.flush();event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',protect);return()=>window.removeEventListener('beforeunload',protect);},[unsaved]);
  useEffect(()=>{
    let active=true;const abort=new AbortController();
    let loading:Promise<void>|null=null;
    async function load(recheck:boolean){
      let started=generation.current,confirmed=false;
      try{
        if((recheck||!initial)&&!await hasOwnerSession(recheck))return;
        if(!active||started!==generation.current)return;
        confirmed=true;
        const {csrf,dev}=await ownerMe(abort.signal);
        if(!active||started!==generation.current)return;
        if(editor.current){
          if(editor.current.session.csrf===csrf)return;
          clear();
          started=generation.current;
        }
        const value=(!recheck&&initial)||await ownerRequest<PersonalReading>(base+"?view=personal","GET",undefined,{csrf,signal:abort.signal});
        // The development stand-in has no per-session secret.
        const storage=dev?null:await openNoteDrafts(articleId,csrf,value.note);
        if(!active||started!==generation.current)return;
        editor.current=createArticleNote(base,csrf,value.note,storage,setNote,()=>setArticleJustSaved(true));
        setLoadFailed(false);setState(value.state);
      }catch(error){
        if(active&&error instanceof OwnerRequestError&&error.status===401)clear();
        else if(active&&confirmed&&started===generation.current&&!editor.current)setLoadFailed(true);
      }finally{if(active)setChecking(false);}
    }
    const read=(recheck:boolean)=>loading??=load(recheck).finally(()=>{loading=null;});
    clear(false);setChecking(true);void read(false);
    const verify=()=>{
      if(document.visibilityState==="hidden"||departing.current)return;
      // Check for logout even if the initial article request is still pending.
      if(loading)void hasOwnerSession(true).catch(()=>{/* A failed probe alone does not expire the session. */});
      else {
        const field=articleNote.current;
        if(field&&document.activeElement===field){
          caret.current={start:field.selectionStart,end:field.selectionEnd,scroll:field.scrollTop};
          focusEditor.current=true;
        }
        setChecking(true);
        void read(true);
      }
    };
    const expired=()=>{if(active){clear();setChecking(false);}};window.addEventListener(OWNER_SESSION_ENDED,expired);
    window.addEventListener("focus",verify);window.addEventListener("pageshow",verify);document.addEventListener("visibilitychange",verify);
    return()=>{active=false;abort.abort();editor.current?.dispose();editor.current=null;window.removeEventListener(OWNER_SESSION_ENDED,expired);window.removeEventListener("focus",verify);window.removeEventListener("pageshow",verify);document.removeEventListener("visibilitychange",verify);};
  },[base,retry]);
  const ids=recommendations?.ids,updateRead=recommendations?.update,authenticated=!!state;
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
    if(!state||checking)return;
    if(location.hash==="#note-editor"&&hashHandled.current!==articleId+":"+location.key){
      hashHandled.current=articleId+":"+location.key;
      hasOpenedTab.current=true;
      hasVisitedArticleTab.current=true;
      setActiveTab("article");
      setSplit(false);
      setView("edit");
      setWindowMode(prev=>(prev==="closed"||prev==="minimized"?"normal":prev));
      focusEditor.current=true;
    }
  },[state,checking,location.hash,location.key,articleId]);
  const isSplit=windowMode==="maximized"&&split;
  // Focus before paint so a new selection in the article survives opening the editor.
  useLayoutEffect(()=>{
    if(checking||windowMode==="closed"||windowMode==="minimized")return;
    if(passages&&activeTab!=="article")return;
    const field=articleNote.current;
    if(focusEditor.current&&field&&(view==="edit"||isSplit)){
      focusEditor.current=false;
      focusPreview.current=false;
      field.focus({preventScroll:true});
      if(caret.current){
        field.setSelectionRange(caret.current.start,caret.current.end);
        field.scrollTop=caret.current.scroll;
        caret.current=null;
      }
      return;
    }
    if(focusPreview.current&&!isSplit&&view==="read"&&readPreviewRef.current){
      focusPreview.current=false;
      readPreviewRef.current.focus({preventScroll:true});
    }
  },[windowMode,view,split,isSplit,activeTab,checking,!!passages,focusTick]);
  const command=async(key:string,work:()=>Promise<void>)=>{
    const started=generation.current;
    setExportFailed(false);setPending(key);setError("");setMessage("");
    try{await work();}
    catch(error){
      if(started!==generation.current)return;
      if(error instanceof OwnerRequestError&&error.status===401){clear();return;}
      const message=key==="note-export"?(error instanceof OwnerRequestError?error.message:"未能获取笔记文件，请重试。"):
        error instanceof OwnerRequestError&&error.status===409?"阅读状态已在其他窗口更新，请刷新后核对。":
        error instanceof OwnerRequestError?error.message:"操作结果未确认，请刷新核对。";
      setExportFailed(key==="note-export");setError(message);
      toast(message,"error",{key,duration:6000});
    }finally{setPending("");}
  };
  const openWindow=(targetView?:"read"|"edit",focus=false,targetTab?:"article"|"passages")=>{
    if(windowMode==="closed"){
      openerRef.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    }
    const chosenTab=passages?(targetTab??(hasOpenedTab.current?activeTab:(!note?.saved.text.trim()&&!dirty&&!note?.recovery&&(passageState.count>0||passageState.hasRecovery)?"passages":"article"))):"article";
    hasOpenedTab.current=true;
    if(chosenTab==="article")hasVisitedArticleTab.current=true;
    if(targetView!==undefined)setSplit(false);
    const nextView=targetView??(note?.saved.text.trim()&&!dirty&&!note.recovery?"read":"edit");
    if(chosenTab==="article"&&(nextView==="edit"||(targetView===undefined&&isSplit))&&(focus||targetView===undefined||targetView==="edit")){
      focusEditor.current=true;
    }
    setActiveTab(chosenTab);
    setView(nextView);
    setWindowMode(prev=>(prev==="closed"||prev==="minimized"?"normal":prev));
  };
  const forceCloseWindow=()=>{
    setWindowMode("closed");
    focusEditor.current=false;
    focusPreview.current=false;
    const target=openerRef.current;
    openerRef.current=null;
    if(target&&target!==document.body&&target.isConnected)target.focus({preventScroll:true});
  };
  const closeWindow=()=>{
    if(passages&&passageActions.current){
      const status=passageActions.current.tryClose();
      if(status!=="closed"){
        setActiveTab("passages");
        return;
      }
    }
    forceCloseWindow();
  };
  const openPassages=useCallback(()=>{
    if(windowMode==="closed"){
      openerRef.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    }
    hasOpenedTab.current=true;
    setActiveTab("passages");
    setWindowMode(prev=>(prev==="closed"||prev==="minimized"?"normal":prev));
  },[windowMode]);
  const switchTab=(nextTab:"article"|"passages")=>{
    if(nextTab===activeTab)return;
    hasOpenedTab.current=true;
    if(activeTab==="article"){
      const field=articleNote.current;
      if(field&&(view==="edit"||isSplit)){
        caret.current={start:field.selectionStart,end:field.selectionEnd,scroll:field.scrollTop};
      }
    }
    setActiveTab(nextTab);
    if(nextTab==="article"){
      dismissToast("quote-to-article");
      if(!hasVisitedArticleTab.current){
        hasVisitedArticleTab.current=true;
        if(note?.text.trim()&&!note.problem&&!note.recovery){
          setView("read");
          return;
        }
      }
      if(view==="edit"||isSplit)focusEditor.current=true;
    }
  };
  const toggleFloatingWorkspace=()=>{
    if(windowMode==="closed"){
      openWindow(undefined,true);
    }else if(windowMode==="minimized"){
      if((!passages||activeTab==="article")&&(view==="edit"||isSplit)){
        focusEditor.current=true;
        setFocusTick(t=>t+1);
      }
      setWindowMode("normal");
    }else{
      closeWindow();
    }
  };
  const windowOpen=windowMode!=="closed"&&windowMode!=="minimized";
  openAddedQuoteRef.current=(hash:string)=>{
    hasOpenedTab.current=true;
    hasVisitedArticleTab.current=true;
    setActiveTab("article");
    setWindowMode(prev=>(prev==="closed"||prev==="minimized"?"normal":prev));
    if(!isSplit){
      setSplit(false);
      setView("read");
      focusPreview.current=true;
      setFocusTick(t=>t+1);
    }
    setHighlightQuote(prev=>({hash,tick:(prev?.tick??0)+1}));
  };
  const quoteToArticle=useCallback((passage:Passage,targetBodyKey:string)=>{
    const control=editor.current;
    if(!control)return;
    const hash=passageHash(targetBodyKey,passage);
    const snippet=formatPassageQuote(targetBodyKey,passage);
    const current=note?.text??"";
    const field=articleNote.current;
    const inArticlePane=windowOpen&&(!passages||activeTab==="article");
    const inArticleEdit=inArticlePane&&(view==="edit"||isSplit)&&!!field;
    let start=current.length,end=current.length;
    if(inArticleEdit&&field){
      if(field.selectionStart!==field.selectionEnd&&document.activeElement!==field){
        const endPos=Math.max(field.selectionStart,field.selectionEnd);
        start=endPos;end=endPos;
      }else{
        start=field.selectionStart;end=field.selectionEnd;
      }
    }
    const before=current.slice(0,start);
    const after=current.slice(end);
    const prefix=before.length===0?"":before.endsWith("\n\n")?"":before.endsWith("\n")?"\n":"\n\n";
    const suffix=after.length===0?"\n":after.startsWith("\n\n")?"":after.startsWith("\n")?"\n":"\n\n";
    const next=before+prefix+snippet+suffix+after;
    if(next.length>articleNoteLimit){
      setError(`添加后将超出文章笔记 ${articleNoteLimit.toLocaleString()} 字上限，请先精简内容或缩短摘录。`);
      hasOpenedTab.current=true;
      hasVisitedArticleTab.current=true;
      setActiveTab("article");
      setWindowMode(prev=>(prev==="closed"||prev==="minimized"?"normal":prev));
      return;
    }
    setError("");
    const pos=(before+prefix+snippet).length;
    if(inArticleEdit&&field){
      caret.current={start:pos,end:pos,scroll:field.scrollTop};
    }
    control.edit(next);
    if(inArticleEdit){
      focusEditor.current=true;
      setFocusTick(t=>t+1);
      if(isSplit)setHighlightQuote(prev=>({hash,tick:(prev?.tick??0)+1}));
      toast("已添加到文章笔记","ok",{key:"quote-to-article"});
    }else if(inArticlePane){
      setHighlightQuote(prev=>({hash,tick:(prev?.tick??0)+1}));
      toast("已添加到文章笔记","ok",{key:"quote-to-article"});
    }else{
      toast("已添加到文章笔记","ok",{
        key:"quote-to-article",
        duration:5000,
        action:{label:"查看",onClick:()=>openAddedQuoteRef.current(hash)},
      });
    }
  },[note?.text,windowOpen,view,isSplit,activeTab,!!passages]);
  const locatePassageInNote=useCallback((hash:string)=>{
    if(!locateHashRef.current)return;
    const ok=locateHashRef.current(hash);
    if(!ok)setMessage("正文已更新或选段已折叠，暂时无法定位这段摘录。");
  },[]);
  const quotedHashes=useMemo(()=>extractQuotedPassageHashes(note?.text??""),[note?.text]);

  const unified=!!passages;
  const selectionTools=passages&&<Suspense fallback={null}><PassageTools key={articleId+passages.bodyKey+authenticated} articleId={articleId} {...passages}
    base={base+'/annotations'} session={editor.current?.session} checking={checking}
    workspaceOpen={windowOpen&&activeTab==="passages"} portalHost={passageHost} headerActionsHost={passageHeaderHost}
    quotedHashes={quotedHashes}
    onDirtyChange={setPassageDirty} onRecoveryChange={setPassageRecovery}
    onOpenPassages={openPassages} onCloseWorkspace={forceCloseWindow}
    onQuoteToArticle={quoteToArticle} onRegisterLocateHash={handleRegisterLocateHash}
    onRegisterActions={handleRegisterActions} onStateChange={handlePassageState}/></Suspense>;
  const control=editor.current;
  const editingArticle=windowOpen&&(!unified||activeTab==="article")&&(view==="edit"||isSplit);
  useLayoutEffect(()=>{control?.setEditing(editingArticle);},[control,editingArticle]);
  if(loadFailed&&!checking)return <div role="alert" className="my-3 text-sm text-hot">私人阅读工具加载失败。
    <button type="button" className={button} onClick={()=>setRetry(value=>value+1)}>重试加载</button></div>;
  if(!state||!note||!control||checking)return <>{selectionTools}</>;
  const {saved,text:draft,recovery,problem,review,saving}=note;
  const articleHref=withLibrarySearch("/admin/reader/articles/"+articleId,libraryReturnSearch);
  const updateReading=(change:{starred:boolean}|{status:string})=>{
    const key="starred" in change?"star-"+articleId:"reading-status";
    return command(key,async()=>{
      const next=await ownerRequest<ReaderState>(base+"/state","PATCH",{expectedVersion:state.version,...change});
      if(editor.current!==control)return;
      if(!next||!("starred" in change?next.starred===change.starred:next.status===change.status)||
        !Number.isSafeInteger(next.version)||next.version<=state.version)throw new Error("阅读状态未确认");
      setState(next);
    });
  };
  const exportNote=()=>command("note-export",async()=>{
    if(departing.current)return;
    const started=generation.current,blob=await ownerDownload(base+'/note.md');
    if(started!==generation.current)return;
    if(downloadUrl.current)URL.revokeObjectURL(downloadUrl.current);
    downloadUrl.current=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=downloadUrl.current;
    link.download='reading-note-'+articleId.replace(/[^\w-]/g,'_')+'.md';
    link.click();
    toast('笔记已生成，开始下载','ok',{key:'note-export'});
  });
  const commandStatus=pending==="note-export"?<StatusBar>正在导出已保存的文章笔记…</StatusBar>:error?
    <StatusBar error>{error} {exportFailed&&<button type="button" disabled={busy} onClick={exportNote} className="underline">重试导出</button>}</StatusBar>:null;
  const hasSavedNote=saved.text.trim().length>0;
  const articleStatus=noteStatus(note);
  const finish=(keepFocusInPreview=false)=>{
    setSplit(false);
    setView("read");
    if(keepFocusInPreview){
      focusPreview.current=true;
      setFocusTick(t=>t+1);
    }
  };
  const edit=()=>{setArticleJustSaved(false);setSplit(false);focusEditor.current=true;setFocusTick(t=>t+1);setView("edit");};
  const toggleSplit=()=>{
    if(windowMode!=="maximized")return;
    if(split){
      setSplit(false);
      if(view==="edit"){focusEditor.current=true;setFocusTick(t=>t+1);}
    }else{
      setArticleJustSaved(false);
      setSplit(true);
      focusEditor.current=true;
      setFocusTick(t=>t+1);
    }
  };
  const toggleArticleMode=()=>{
    if(!isSplit&&view==="read")edit();
    else finish(true);
  };
  const syncSplitScroll=(source:"editor"|"preview")=>{
    const from=source==="editor"?articleNote.current:splitPreviewRef.current;
    const to=source==="editor"?splitPreviewRef.current:articleNote.current;
    if(!from||!to)return;
    const now=performance.now();
    if(syncScrollLock.current&&syncScrollLock.current.source!==source&&now<syncScrollLock.current.until)return;
    const fromMax=from.scrollHeight-from.clientHeight;
    const toMax=to.scrollHeight-to.clientHeight;
    if(fromMax<=0||toMax<=0)return;
    const ratio=Math.min(1,Math.max(0,from.scrollTop/fromMax));
    syncScrollLock.current={source,until:now+80};
    to.scrollTop=Math.round(ratio*toMax);
  };
  const statusMessage=problem==="failed"?unconfirmedNote:
    problem==="compare"?"暂时无法载入笔记。草稿已保留，请稍后再试。":
    review?"请对照已保存的笔记，选择保留哪份内容。":"保存冲突，另一窗口已修改笔记。请核对后再保存。";

  const anyAlert=!!problem||!!recovery||passageState.hasProblem||passageState.hasRecovery;
  const anyDirty=dirty||passageState.dirty;
  const triggerParts=[
    passageState.count>0?`${passageState.count} 处划线`:"",
    problem?articleStatus:passageState.hasProblem?passageState.status||"待核对":(recovery||passageState.hasRecovery)?"有草稿":anyDirty?"未保存":"",
  ].filter(Boolean);
  const triggerLabel=unified?(triggerParts.length?`笔记（${triggerParts.join("，")}）`:"笔记")
    :(dirty||recovery?`文章笔记（${articleStatus}）`:"文章笔记");

  const windowStatus=unified&&activeTab==="passages"?passageState.status:articleStatus;
  const windowAttention=unified&&activeTab==="passages"?passageState.attention:(!!problem||!!recovery);
  const accessibleTitle=unified?(activeTab==="article"?"文章笔记":passageState.view==="edit"?"选区笔记":"本文划线与笔记"):undefined;
  const canArticleSave=dirty&&!problem&&!saving;
  const articleSaveTip=saveTip(note,canArticleSave);
  const articleExportTip=dirty||recovery?"导出已保存笔记 Markdown（不含当前草稿）":"导出文章笔记 Markdown";

  return <>{selectionTools}
    {headerActions&&createPortal(<Suspense fallback={null}>
      <DeleteArticle articleId={articleId} articleListUrl={articleListUrl} unsaved={hasDraft.current} busy={busy}/>
    </Suspense>,headerActions)}
    {passages?.actionHost&&createPortal(
      <button type="button" className="floating-tool-button" title={triggerLabel} data-note-alert={anyAlert?true:undefined}
        aria-label={triggerLabel} aria-haspopup="dialog" aria-pressed={windowOpen} onClick={toggleFloatingWorkspace}>
        <IconDoc size={20}/>
        {passageState.count>0&&<span className="floating-tool-badge" aria-hidden="true">{passageState.count}</span>}
      </button>,
      passages.actionHost,
    )}
    {!passages?.actionHost&&windowMode==="closed"&&createPortal(
      <button type="button" className="note-floating-trigger" aria-label={"打开"+triggerLabel} aria-haspopup="dialog" onClick={()=>openWindow(undefined,true)}>
        <IconDoc size={17}/><span>{triggerLabel}</span>
      </button>,
      document.body,
    )}
    {windowMode!=="closed"&&<NoteWindow
      mode={windowMode}
      title={unified?"笔记":"文章笔记"}
      accessibleTitle={accessibleTitle}
      status={windowStatus}
      attention={windowAttention}
      hasFloatingTools={!!passages?.actionHost}
      headerLead={unified&&activeTab==="passages"&&passageState.view==="edit"?<button type="button" className="note-window-lead"
        aria-label="返回划线列表" title="返回划线列表" onClick={()=>passageActions.current?.backToList()}><IconArrowLeft size={16}/></button>:undefined}
      tabs={unified?<div className="note-window-tabs" role="tablist" aria-label="笔记工作区"
        onKeyDown={event=>{
          if(event.key!=="ArrowLeft"&&event.key!=="ArrowRight"&&event.key!=="Home"&&event.key!=="End")return;
          event.preventDefault();
          const next=event.key==="Home"?"article":event.key==="End"?"passages":activeTab==="article"?"passages":"article";
          switchTab(next);
          (next==="article"?articleTabRef:passagesTabRef).current?.focus();
        }}>
        <button ref={articleTabRef} type="button" role="tab" aria-selected={activeTab==="article"}
          aria-controls={articlePanelId} tabIndex={activeTab==="article"?0:-1} onClick={()=>switchTab("article")}>文章笔记</button>
        <button ref={passagesTabRef} type="button" role="tab" aria-selected={activeTab==="passages"}
          aria-controls={passagesPanelId} tabIndex={activeTab==="passages"?0:-1} onClick={()=>switchTab("passages")}>
          划线与笔记{passageState.count>0&&<span className="note-tab-count"> {passageState.count}</span>}
        </button>
      </div>:undefined}
      headerActions={unified&&activeTab==="passages"&&passageState.view==="edit"?<div className="note-window-header-actions" ref={setPassageHeaderHost}/>:undefined}
      onModeChange={mode=>{
        if(mode!=="maximized"&&isSplit){
          const field=articleNote.current;
          if(field&&(!unified||activeTab==="article")){
            caret.current={start:field.selectionStart,end:field.selectionEnd,scroll:field.scrollTop};
          }
          setSplit(false);
          if(dirty||view==="edit"){
            setView("edit");
            if(mode!=="minimized"){focusEditor.current=true;setFocusTick(t=>t+1);}
          }
        }
        if(mode==="minimized"){
          const field=articleNote.current;
          if((!unified||activeTab==="article")&&(view==="edit"||isSplit)&&field){
            caret.current={start:field.selectionStart,end:field.selectionEnd,scroll:field.scrollTop};
          }
        }else if(windowMode==="minimized"&&(!unified||activeTab==="article")&&(view==="edit"||isSplit)){
          focusEditor.current=true;
          setFocusTick(t=>t+1);
        }
        setWindowMode(mode);
      }}
      onClose={closeWindow}
      onSave={()=>{
        if(unified&&activeTab==="passages")passageActions.current?.saveNow();
        else manualSaveArticle();
      }}
      onDone={()=>{
        if(unified&&activeTab==="passages"){
          if(passageState.view==="edit")passageActions.current?.done();
        }else{
          finish(true);
        }
      }}
      onToggleMode={!unified||activeTab==="article"?toggleArticleMode:undefined}
    >
      <div className="note-window-pane" id={unified?articlePanelId:undefined} role={unified?"tabpanel":undefined}
        aria-label={unified?"文章批注面板":undefined} hidden={unified&&activeTab!=="article"}>
        <div className="note-window-subbar">
          <div className="note-window-tabs" role="group" aria-label="笔记模式">
            <button type="button" aria-pressed={!isSplit&&view==="read"} aria-keyshortcuts="Control+e Meta+e" title="阅读 (Ctrl+E)" onClick={()=>finish()}>阅读</button>
            <button type="button" aria-pressed={!isSplit&&view==="edit"} aria-keyshortcuts="Control+e Meta+e" title="编辑 (Ctrl+E)" onClick={edit}>编辑</button>
            {windowMode==="maximized"&&<button type="button" aria-pressed={isSplit} onClick={toggleSplit}>双栏</button>}
          </div>
          <div className="note-window-subbar-end">
            {(view==="edit"||isSplit)&&<span className="note-tip-wrap" data-tip={articleSaveTip}>
              <button type="button" className="note-icon-btn" aria-label="立即保存" aria-keyshortcuts="Control+s Meta+s"
                disabled={!canArticleSave} data-dirty={canArticleSave?"true":undefined} data-saved={!dirty&&articleJustSaved?"true":undefined}
                onClick={manualSaveArticle}>{!dirty&&articleJustSaved?<IconCheck size={16}/>:<IconSave size={16}/>}</button>
            </span>}
            <span className="note-tip-wrap" data-tip={articleExportTip}>
              <button type="button" className="note-icon-btn" aria-label="导出 Markdown" disabled={busy} onClick={exportNote}>
                <IconDownload size={16}/>
              </button>
            </span>
          </div>
        </div>
        {recovery&&<div className="note-window-notice">
          <p>本机有一份未同步的草稿。{recovery.version!==saved.version?"已保存的笔记有变化，恢复后请核对。":""}</p>
          <p className="note-window-copy" tabIndex={0}>{recovery.text||"（空笔记）"}</p>
          <button type="button" className="note-window-btn primary" onClick={()=>{control.recover(recovery);edit();articleNote.current?.focus();}}>恢复草稿</button>
          <button type="button" className="note-window-btn" onClick={()=>{if(window.confirm("放弃这份本机草稿？已保存的笔记不受影响。"))control.discard(recovery);}}>放弃草稿</button>
        </div>}
        {problem&&<div className="note-window-notice">
          <p role="alert" className="text-amber-ink">{statusMessage}</p>
          {review?<>
            <p className="font-medium">已保存的笔记</p>
            <p className="note-window-copy" tabIndex={0}>{saved.text||"（空笔记）"}</p>
            <button type="button" className="note-window-btn" onClick={control.overwrite}>用当前草稿覆盖</button>
            <button type="button" className="note-window-btn" onClick={()=>{if(window.confirm("放弃当前草稿，采用已保存的笔记？"))control.adopt();}}>采用已保存的笔记</button>
          </>:<>
            {problem==="failed"&&<button type="button" className="note-window-btn" disabled={note.comparing} onClick={control.overwrite}>重试</button>}
            <button type="button" className="note-window-btn" disabled={note.comparing} onClick={control.compare}>{note.comparing?"载入中…":"查看差异"}</button>
          </>}
        </div>}
        {isSplit?<div className="note-window-split">
          <div className="note-window-split-editor">
            <label className="note-window-field"><span className="sr-only">文章笔记</span>
              <textarea ref={articleNote} className="note-window-textarea" maxLength={articleNoteLimit} value={draft}
                placeholder="写下文章笔记…（支持 Markdown，停笔 1 秒自动保存）"
                onCompositionStart={()=>control.composition(true)} onCompositionEnd={()=>control.composition(false)}
                onScroll={()=>syncSplitScroll("editor")}
                onKeyDown={event=>{
                  if(event.key==="Escape"&&!event.nativeEvent.isComposing&&!event.repeat){
                    event.preventDefault();
                    event.stopPropagation();
                    finish(true);
                  }
                }}
                onChange={event=>{setMessage("");setArticleJustSaved(false);control.edit(event.target.value);}}/>
            </label>
            <div className="note-window-editor-foot"><span className="passage-counter">{draft.length} / {articleNoteLimit}</span></div>
          </div>
          <div ref={splitPreviewRef} className="note-window-scroll note-window-split-preview" onScroll={()=>syncSplitScroll("preview")}>
            {dirty&&<p className="text-sm text-amber-ink">正在预览未保存的草稿</p>}
            {draft.trim()?<Suspense fallback={<p className="text-sm text-ink-3">正在加载排版…</p>}><NoteMarkdown text={draft} articleHref={"/items/"+articleId} onLocatePassage={unified?locatePassageInNote:undefined} highlightPassage={highlightQuote}/></Suspense>:<p className="text-sm text-ink-3">还没有文章笔记。</p>}
          </div>
        </div>:view==="read"?<div ref={readPreviewRef} tabIndex={-1} className="note-window-scroll"
          onDoubleClick={event=>{
            if((event.target as Element|null)?.closest("a, button, [role='button'], input, summary"))return;
            edit();
          }}>
          {dirty&&<p className="text-sm text-amber-ink">正在预览未保存的草稿</p>}
          {draft.trim()?<Suspense fallback={<p className="text-sm text-ink-3">正在加载排版…</p>}><NoteMarkdown text={draft} articleHref={"/items/"+articleId} onLocatePassage={unified?locatePassageInNote:undefined} highlightPassage={highlightQuote}/></Suspense>:<p className="text-sm text-ink-3">还没有文章笔记。</p>}
        </div>:<>
          <label className="note-window-field"><span className="sr-only">文章笔记</span>
            <textarea ref={articleNote} className="note-window-textarea" maxLength={articleNoteLimit} value={draft}
              placeholder="写下文章笔记…（支持 Markdown，停笔 1 秒自动保存）"
              onCompositionStart={()=>control.composition(true)} onCompositionEnd={()=>control.composition(false)}
              onKeyDown={event=>{
                if(event.key==="Escape"&&!event.nativeEvent.isComposing&&!event.repeat){
                  event.preventDefault();
                  event.stopPropagation();
                  finish(true);
                }
              }}
              onChange={event=>{setMessage("");setArticleJustSaved(false);control.edit(event.target.value);}}/>
          </label>
          <div className="note-window-editor-foot"><span className="passage-counter">{draft.length} / {articleNoteLimit}</span></div>
        </>}
        {dirty&&note.localFailed&&<p role="alert" className="text-sm text-hot">无法在本机暂存草稿，请等笔记保存成功后再离开。</p>}
        {commandStatus}
        {message&&<p role="status" className="text-sm text-ink-3">{message}</p>}
      </div>
      {unified&&<div className="note-window-pane" id={passagesPanelId} role="tabpanel" aria-label="选段批注面板" ref={setPassageHost} hidden={activeTab!=="passages"}/>}
    </NoteWindow>}
    <section id="private-tools" tabIndex={-1} aria-label="站主私人阅读" className="my-8 border-y border-line py-5">
      <div className="mb-4 flex flex-wrap items-center gap-3"><h2 className="mr-auto text-lg font-semibold">私人阅读</h2><Link state={libraryReturn(location.state)} to={"/admin/reader"+libraryReturnSearch} className="text-sm text-accent">私人书库</Link><Link to={noteReviewHref()} className="text-sm text-accent">笔记回顾</Link>{!location.pathname.startsWith("/admin/reader/")&&<Link to={articleHref} className="text-sm text-accent">私人阅读全文</Link>}</div>
      {passages&&<div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="text-ink-3">在书库中检索本文标题</span>
        <Link className="article-tool-link" to={'/admin/reader/research?article='+articleId} state={{research:'articles'}}>查找相似段落</Link>
        <Link className="article-tool-link" to={'/admin/reader/research?article='+articleId} state={{research:'notes'}}>查找相关笔记</Link>
      </div>}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button className={button} disabled={busy} aria-pressed={state.starred} aria-busy={pending.startsWith("star-")}
          onClick={()=>void updateReading({starred:!state.starred})}>{state.starred?"取消收藏":"收藏文章"}</button>
        <label>阅读状态 <select aria-label="阅读状态" aria-busy={pending==="reading-status"} className={button} disabled={busy} value={state.status}
          onChange={event=>void updateReading({status:event.target.value})}>
          <option value="to-read">待读</option><option value="reading">在读</option><option value="read">已读</option></select></label>
        <span role="status" className="grid size-4 shrink-0 place-items-center text-ink-3">
          {updatingReading&&showReadingUpdate&&<><IconSpinner size={16}/><span className="sr-only">{pending==="reading-status"?"正在更新阅读状态…":"正在更新收藏…"}</span></>}
        </span>
      </div>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-sm font-medium">文章笔记</h3>
          {(dirty||recovery)&&<span className="text-sm text-amber-ink">{articleStatus}</span>}
        </div>
        {hasSavedNote?<Suspense fallback={<p className="text-sm text-ink-3">正在加载排版…</p>}><NoteMarkdown text={saved.text} articleHref={"/items/"+articleId} onLocatePassage={unified?locatePassageInNote:undefined}/></Suspense>:<p className="text-sm text-ink-3">还没有文章笔记。</p>}
        <div className="flex flex-wrap gap-3">
          {hasSavedNote&&<button type="button" className={button} disabled={busy} onClick={()=>openWindow(dirty?"edit":"read",dirty,"article")}>打开笔记窗口</button>}
          <button type="button" className={button} disabled={busy} onClick={()=>openWindow("edit",true,"article")}>编辑笔记</button>
          <button type="button" className={button} disabled={busy} onClick={exportNote}>导出文章笔记 Markdown</button>
        </div>
        {!windowOpen&&problem&&<p role="alert" className="text-sm text-amber-ink">文章笔记尚未保存，请打开笔记窗口处理。</p>}
        {!windowOpen&&recovery&&<button type="button" className="text-accent underline" onClick={()=>openWindow("edit",true,"article")}>查看未同步的草稿</button>}
        {(!windowOpen||activeTab==="passages")&&commandStatus}
        {!windowOpen&&message&&<p role="status" className="text-sm text-ink-3">{message}</p>}
      </div>
    </section>
  </>;
}
