import {Fragment,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Link} from 'react-router';
import type {ArticlePassages} from '@agidawn/web/modules';
import {IconClose,IconMessage,IconMore,IconShare} from '../../../apps/web/app/components/icons.tsx';
import {ownerRequest,OwnerRequestError} from '../client.ts';
import {annotationColors,annotationNoteLimit,annotationQuoteLimit,type AnnotationColor,type ArticleAnnotations,type Passage,type PassageAnnotation} from '../contracts.ts';
import type {NoteSession} from './article-note.ts';
import {samePassage,validTarget,type PassageTarget} from './note-drafts.ts';
import {colors,deleteLabel,writeMark,type Selection} from './passage-note.ts';
import PassageNote,{type PassageEditorBridge} from './PassageNote.tsx';
import PassageDialog from './PassageDialog.tsx';
import PassageShare from './PassageShare.tsx';
import PassageList from './PassageList.tsx';
import {passageUrl} from './passage-text.ts';
import {anchorPosition,usePassageSelection,usePassageToolbar} from './usePassageSelection.ts';
import './passages.css';

export interface PassageWorkspaceState {
  count:number;
  dirty:boolean;
  hasRecovery:boolean;
  hasProblem:boolean;
  attention:boolean;
  status:string;
  view:'list'|'edit';
  comparing:boolean;
}

export interface PassageWorkspaceActions {
  flush:()=>void;
  flushAndNotify:()=>void;
  saveNow:()=>void;
  done:()=>void;
  backToList:()=>void;
  tryClose:()=>'closed'|'pending'|'cancelled';
}

const empty:PassageAnnotation[]=[];
type ModalPanel={kind:'share';passage:Passage};
type ListFilter='all'|'noted'|'highlight';
type EditingEntry={key:string;target:PassageTarget;mark?:PassageAnnotation;startDeleting?:boolean};
type PendingSwitch={passage:Passage;mark?:PassageAnnotation;fromList:boolean;deleting:boolean};
const passageKey=(target:Passage&{bodyKey:string})=>`${target.bodyKey}:${target.start}:${target.end}:${target.quote}`;
type Props=ArticlePassages&{
  articleId:string;base:string;session?:NoteSession;checking:boolean;
  workspaceOpen:boolean;portalHost:HTMLElement|null;headerActionsHost:HTMLElement|null;
  onDirtyChange:(dirty:boolean)=>void;onRecoveryChange:(pending:boolean)=>void;
  onOpenPassages:()=>void;onCloseWorkspace:()=>void;
  onQuoteToArticle:(passage:Passage,bodyKey:string)=>void;
  onRegisterLocateHash:(fn:((hash:string)=>boolean)|null)=>void;
  onRegisterActions:(actions:PassageWorkspaceActions|null)=>void;
  onStateChange:(state:PassageWorkspaceState)=>void;
};
const expired=(err:unknown)=>err instanceof OwnerRequestError&&err.status===401;

export default function PassageTools({
  articleId,body,bodyKey,title,credit,base,session,checking,
  workspaceOpen,portalHost,headerActionsHost,onDirtyChange,onRecoveryChange,
  onOpenPassages,onCloseWorkspace,onQuoteToArticle,onRegisterLocateHash,onRegisterActions,onStateChange,
}:Props){
  const owner=!!session;
  const [marks,setMarks]=useState<PassageAnnotation[]>(empty),[loading,setLoading]=useState(owner),[loadError,setLoadError]=useState('');
  const [editing,setEditing]=useState<EditingEntry|null>(null);
  const [inDeleteDialog,setInDeleteDialog]=useState(false);
  const [modal,setModal]=useState<ModalPanel|null>(null);
  const [peek,setPeek]=useState<{mark:PassageAnnotation;ranges:Range[]}|null>(null);
  const [openCluster,setOpenCluster]=useState<string|null>(null);
  const [hoveredCluster,setHoveredCluster]=useState<string|null>(null);
  const [dismissedClusterKey,setDismissedClusterKey]=useState<string|null>(null);
  const [hoveredPreviewKey,setHoveredPreviewKey]=useState<string|null>(null);
  const [focusedPreviewKey,setFocusedPreviewKey]=useState<string|null>(null);
  const [dismissedPreviewKey,setDismissedPreviewKey]=useState<string|null>(null);
  const [toolbarMenuOpen,setToolbarMenuOpen]=useState(false);
  const [toolbarMenuAbove,setToolbarMenuAbove]=useState(false);
  const [listFilter,setListFilter]=useState<ListFilter>('all');
  const [listIssue,setListIssue]=useState('');
  const [busy,setBusy]=useState(false);
  const [color,setColor]=useState<AnnotationColor>('yellow');
  const [feedback,setFeedback]=useState<{text:string}|null>(null);
  const [bridge,setBridge]=useState<PassageEditorBridge|null>(null);
  const alive=useRef(true),working=useRef(false);
  const bridgeRef=useRef<PassageEditorBridge|null>(null);bridgeRef.current=bridge;
  const marksRef=useRef(marks);marksRef.current=marks;
  const workspaceOpenRef=useRef(workspaceOpen);workspaceOpenRef.current=workspaceOpen;
  const editingFromListRef=useRef(false);
  const lastListFocusIdRef=useRef<string|null>(null);
  const pendingSwitchRef=useRef<PendingSwitch|null>(null);
  const peekRef=useRef<HTMLDivElement>(null);
  const toolbarMoreRef=useRef<HTMLDivElement>(null),toolbarMenuRef=useRef<HTMLDivElement>(null);
  const visible=owner&&!checking?marks:empty;

  const activeEditingPassage=editing&&!inDeleteDialog?{
    start:editing.target.start,end:editing.target.end,quote:editing.target.quote,
    bodyKey:editing.target.bodyKey,color:bridge?.color??editing.target.color,
  }:null;

  const {pick,clear,resume,toolbar,linkMessage,markerClusters,locateMark,locateHash}=usePassageSelection(
    body,bodyKey,visible,!!modal||busy,activeEditingPassage,
    hit=>{
      if(!owner||checking)return false;
      if(hit.mark.note.trim()){
        setToolbarMenuOpen(false);
        setOpenCluster(null);
        setHoveredCluster(null);
        setHoveredPreviewKey(null);
        setFocusedPreviewKey(null);
        setPeek(hit);
        return true;
      }
      setPeek(null);
      return false;
    },
    ()=>{setPeek(null);setOpenCluster(null);setHoveredCluster(null);setHoveredPreviewKey(null);setFocusedPreviewKey(null);setToolbarMenuOpen(false);},
  );
  const showBar=!!pick&&!modal;
  usePassageToolbar(toolbar,pick,showBar);

  useEffect(()=>{
    onRegisterLocateHash(locateHash);
    return ()=>onRegisterLocateHash(null);
  },[locateHash,onRegisterLocateHash]);

  useEffect(()=>{
    if(!pick)setToolbarMenuOpen(false);
  },[pick]);

  useLayoutEffect(()=>{
    if(!toolbarMenuOpen){setToolbarMenuAbove(false);return;}
    const updatePlacement=()=>{
      const trigger=toolbarMoreRef.current,panel=toolbarMenuRef.current;
      if(!trigger||!panel)return;
      const tRect=trigger.getBoundingClientRect(),pRect=panel.getBoundingClientRect();
      setToolbarMenuAbove(tRect.bottom+pRect.height+8>window.innerHeight&&tRect.top-pRect.height-8>=8);
    };
    updatePlacement();
    const observer=new ResizeObserver(updatePlacement);
    if(toolbarMenuRef.current)observer.observe(toolbarMenuRef.current);
    window.addEventListener('scroll',updatePlacement,true);
    window.addEventListener('resize',updatePlacement);
    return ()=>{observer.disconnect();window.removeEventListener('scroll',updatePlacement,true);window.removeEventListener('resize',updatePlacement);};
  },[toolbarMenuOpen]);

  useEffect(()=>{
    if(!peek)return;
    const latest=visible.find(item=>item.id===peek.mark.id);
    if(!latest||!latest.note.trim()){setPeek(null);return;}
    if(latest!==peek.mark)setPeek({...peek,mark:latest});
  },[visible,peek]);

  useLayoutEffect(()=>{
    const box=peekRef.current;
    if(!box||!peek)return;
    const position=()=>{
      const {width,height}=box.getBoundingClientRect();
      const pos=anchorPosition(peek.ranges,width,height);
      if(!pos){box.style.visibility='hidden';return;}
      box.style.visibility='visible';
      box.style.left=pos.left+'px';
      box.style.top=pos.top+'px';
    };
    position();
    const observer=new ResizeObserver(position);observer.observe(box);
    window.addEventListener('scroll',position,true);window.addEventListener('resize',position);
    return ()=>{observer.disconnect();window.removeEventListener('scroll',position,true);window.removeEventListener('resize',position);};
  },[peek]);

  useEffect(()=>{
    const visiblePreviewKey=(hoveredPreviewKey||focusedPreviewKey)&&((hoveredPreviewKey&&dismissedPreviewKey!==hoveredPreviewKey)?hoveredPreviewKey:(focusedPreviewKey&&dismissedPreviewKey!==focusedPreviewKey)?focusedPreviewKey:null);
    if(!peek&&!toolbarMenuOpen&&!openCluster&&!hoveredCluster&&!visiblePreviewKey)return;
    const onKey=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.isComposing)return;
      if(toolbarMenuOpen){event.preventDefault();event.stopPropagation();setToolbarMenuOpen(false);return;}
      if(openCluster||hoveredCluster){
        event.preventDefault();event.stopPropagation();
        const key=openCluster??hoveredCluster;
        if(key)setDismissedClusterKey(key);
        setOpenCluster(null);
        setHoveredCluster(null);
        return;
      }
      if(visiblePreviewKey){
        event.preventDefault();event.stopPropagation();
        setDismissedPreviewKey(visiblePreviewKey);
        setHoveredPreviewKey(null);
        setFocusedPreviewKey(null);
        return;
      }
      if(peek){event.preventDefault();event.stopPropagation();setPeek(null);}
    };
    document.addEventListener('keydown',onKey,true);
    return ()=>document.removeEventListener('keydown',onKey,true);
  },[peek,toolbarMenuOpen,openCluster,hoveredCluster,hoveredPreviewKey,focusedPreviewKey,dismissedPreviewKey]);

  const forgetSynced=(items:PassageAnnotation[])=>{
    for(const draft of session?.storage?.passages??[]){
      if(items.some(item=>samePassage(item,draft.target)&&item.note===draft.text&&item.color===draft.target.color))draft.remove();
    }
  };
  const read=async(signal=AbortSignal.timeout(15000))=>{
    const {items}=await ownerRequest<ArticleAnnotations>(base,'GET',undefined,{signal,csrf:session?.csrf});
    if(!Array.isArray(items)||!items.every(item=>validTarget(item)&&typeof item.id==='string'&&item.id
      &&Number.isSafeInteger(item.version)&&item.version>0&&typeof item.note==='string'&&item.note.length<=annotationNoteLimit)){
      throw new Error('无法载入划线');
    }
    if(!signal.aborted&&alive.current&&!session?.signal.aborted){
      forgetSynced(items);
      setMarks(items);setLoadError('');
    }
    return items;
  };
  useEffect(()=>{
    alive.current=true;
    const abort=new AbortController();
    if(session)read(abort.signal)
      .catch(err=>{if(!abort.signal.aborted&&!expired(err))setLoadError('私人划线暂时无法载入。');})
      .finally(()=>{if(!abort.signal.aborted)setLoading(false);});
    else{
      setMarks(empty);setEditing(null);setInDeleteDialog(false);
      setPeek(null);setOpenCluster(null);setHoveredCluster(null);
      setHoveredPreviewKey(null);setFocusedPreviewKey(null);
      setDismissedPreviewKey(null);setDismissedClusterKey(null);
      pendingSwitchRef.current=null;setLoadError('');
    }
    return ()=>{alive.current=false;abort.abort();};
  },[base,session]);

  const drafts=session?.storage?.passages.filter(draft=>draft.current()&&(
    draft.target.bodyKey===bodyKey||marks.some(mark=>samePassage(mark,draft.target))
  ))??[];
  const pending=drafts.length>0;
  useEffect(()=>{onRecoveryChange(pending);return ()=>onRecoveryChange(false);},[pending,onRecoveryChange]);
  useEffect(()=>{
    if(!feedback)return;
    const timer=setTimeout(()=>setFeedback(null),4000);
    return ()=>clearTimeout(timer);
  },[feedback]);

  const saved=(next:PassageAnnotation)=>{
    forgetSynced([next]);
    setMarks(items=>[...items.filter(item=>item.id!==next.id),next]);setColor(next.color);
  };
  const reload=async()=>{
    if(working.current)return;
    working.current=true;setBusy(true);
    try{await read();}
    catch(err){if(alive.current&&!expired(err))setLoadError('私人划线暂时无法载入。');}
    finally{working.current=false;if(alive.current)setBusy(false);}
  };
  const valid=(passage:Passage)=>{
    if(passage.quote.length<=annotationQuoteLimit)return true;
    setFeedback({text:'这段选文太长，请缩短到 20,000 字符以内。'});
    return false;
  };
  const saveColor=async(chosen:AnnotationColor,targetOverride?:{passage:Passage;mark?:PassageAnnotation})=>{
    const source=targetOverride??pick;
    if(!session||!source||working.current||!valid(source.passage))return;
    const sourceBodyKey=source.mark?.bodyKey??bodyKey;
    if(editing&&!inDeleteDialog&&samePassage(editing.target,{...source.passage,bodyKey:sourceBodyKey})){
      bridgeRef.current?.changeColor(chosen,!targetOverride);
      if(!targetOverride)clear();
      return;
    }
    working.current=true;setBusy(true);setFeedback(null);
    const {mark,passage}=source;
    try{
      const next=await writeMark(base,session.csrf,{...passage,bodyKey:sourceBodyKey,color:chosen},mark,mark?.note??'');
      if(!alive.current||session.signal.aborted)return;
      saved(next);
      if(!targetOverride)clear();
      setFeedback({text:mark?'划线样式已保存':'划线已保存'});
    }catch(err){
      if(!alive.current||expired(err))return;
      if(!targetOverride)clear();
      setPeek(null);
      setLoadError('划线保存结果未确认，请重新载入核对。');
      onOpenPassages();
    }finally{working.current=false;if(alive.current)setBusy(false);}
  };

  const applyOpen=(passage:Passage,mark:PassageAnnotation|undefined,fromList:boolean,deleting:boolean)=>{
    const target={start:passage.start,end:passage.end,quote:passage.quote,bodyKey:mark?.bodyKey??bodyKey,color:mark?.color??color};
    const draft=drafts.find(item=>samePassage(item.target,target));
    const entryId=mark?.id??`${target.bodyKey}:${target.start}:${target.end}`;
    editingFromListRef.current=fromList;
    lastListFocusIdRef.current=fromList?entryId:null;
    setFeedback(null);setListIssue('');setPeek(null);setOpenCluster(null);setHoveredCluster(null);setHoveredPreviewKey(null);setFocusedPreviewKey(null);
    setInDeleteDialog(deleting);
    setEditing({key:passageKey(target),target:mark?target:draft?.target??target,mark,startDeleting:deleting});
    clear();
    if(!deleting)onOpenPassages();
  };

  const openNote=(passage:Passage,mark?:PassageAnnotation,fromList=false,deleting=false)=>{
    if(!owner||busy||loadError||!valid(passage))return;
    const key=passageKey({...passage,bodyKey:mark?.bodyKey??bodyKey});
    if(editing&&editing.key===key){
      if(inDeleteDialog)return;
      pendingSwitchRef.current=null;
      if(fromList){
        editingFromListRef.current=true;
        lastListFocusIdRef.current=mark?.id??`${mark?.bodyKey??bodyKey}:${passage.start}:${passage.end}`;
      }
      setPeek(null);setOpenCluster(null);setHoveredCluster(null);setHoveredPreviewKey(null);setFocusedPreviewKey(null);
      clear();
      if(deleting){
        bridgeRef.current?.requestDelete();
      }else{
        onOpenPassages();
        bridgeRef.current?.focus();
      }
      return;
    }
    if(editing){
      if(inDeleteDialog)return;
      const outcome=bridgeRef.current?bridgeRef.current.abandon('switch'):'closed';
      if(outcome==='cancelled')return;
      if(outcome==='pending'){
        pendingSwitchRef.current={passage,mark,fromList,deleting};
        onOpenPassages();
        return;
      }
    }
    applyOpen(passage,mark,fromList,deleting);
  };

  const restoreListFocus=()=>{
    const targetId=lastListFocusIdRef.current;
    requestAnimationFrame(()=>{
      if(!portalHost)return;
      const el=(targetId?portalHost.querySelector<HTMLElement>(`[data-passage-edit="${CSS.escape(targetId)}"],[data-passage-draft="${CSS.escape(targetId)}"]`):null)
        ??portalHost.querySelector<HTMLElement>('[data-passage-edit],[data-passage-draft],.passage-filter-pills button');
      el?.focus({preventScroll:true});
    });
  };

  const closePassageEditor=(reason:'done'|'back'|'close'|'switch')=>{
    if(reason==='switch'){
      const next=pendingSwitchRef.current;
      pendingSwitchRef.current=null;
      if(next){
        const nextBodyKey=next.mark?.bodyKey??bodyKey;
        const latestMark=marksRef.current.find(m=>samePassage(m,{...next.passage,bodyKey:nextBodyKey}));
        applyOpen(next.passage,latestMark??next.mark,next.fromList,next.deleting);
      }else{
        setEditing(null);
        setInDeleteDialog(false);
      }
      return;
    }
    pendingSwitchRef.current=null;
    const wasFromList=editingFromListRef.current;
    const wasDeleteOnly=!!editing?.startDeleting&&inDeleteDialog;
    setEditing(null);
    setInDeleteDialog(false);
    if(reason==='back'||(reason==='close'&&wasFromList&&wasDeleteOnly)){onOpenPassages();restoreListFocus();return;}
    if(!workspaceOpenRef.current)return;
    if(reason==='close'||(reason==='done'&&!wasFromList&&!wasDeleteOnly)){onCloseWorkspace();return;}
    if(reason==='done'&&wasFromList){onOpenPassages();restoreListFocus();return;}
  };

  useLayoutEffect(()=>{
    onRegisterActions({
      flush:()=>bridgeRef.current?.flush(),
      flushAndNotify:()=>bridgeRef.current?.flushAndNotify(),
      saveNow:()=>bridgeRef.current?.saveNow(),
      done:()=>bridgeRef.current?.finish('done'),
      backToList:()=>bridgeRef.current?.finish('back'),
      tryClose:()=>{
        if(!editing||inDeleteDialog)return 'closed';
        const outcome=bridgeRef.current?bridgeRef.current.abandon('close'):'closed';
        if(outcome==='closed'){setEditing(null);setInDeleteDialog(false);}
        return outcome;
      },
    });
    return ()=>onRegisterActions(null);
  },[editing,inDeleteDialog,onRegisterActions]);

  useLayoutEffect(()=>{
    const isEdit=!!editing&&!inDeleteDialog;
    const status=isEdit&&bridge?bridge.status:loading?'载入中…':loadError?'载入失败':pending?'有草稿':'';
    const attention=isEdit&&bridge?bridge.attention:!!loadError||pending;
    onStateChange({
      count:visible.length,
      dirty:!!bridge?.dirty,
      hasRecovery:pending,
      hasProblem:!!bridge?.hasProblem||!!loadError,
      attention,
      status,
      view:isEdit?'edit':'list',
      comparing:!!bridge?.comparing,
    });
  },[visible.length,editing,inDeleteDialog,bridge,loading,loadError,pending,onStateChange]);

  const disabled=busy||checking||loading||!!loadError;
  const notedCount=visible.filter(m=>m.note.trim()).length;
  const highlightOnlyCount=visible.length-notedCount;
  const filteredMarks=listFilter==='noted'?visible.filter(m=>m.note.trim())
    :listFilter==='highlight'?visible.filter(m=>!m.note.trim()):visible;
  useEffect(()=>{
    if((listFilter==='noted'&&notedCount===0)||(listFilter==='highlight'&&highlightOnlyCount===0)){
      setListFilter('all');
    }
  },[listFilter,notedCount,highlightOnlyCount]);
  const currentEditing=!!editing&&!inDeleteDialog;

  return <>
    {owner&&!checking&&<div role="status" aria-live="polite" aria-atomic="true" className="passage-feedback">
      {feedback&&<span>{feedback.text}</span>}</div>}
    {owner&&!checking&&body.current&&markerClusters.length>0&&createPortal(
      <div className="passage-margin-rail" aria-label="段落笔记标记">
        {markerClusters.map(cluster=>cluster.marks.length===1?(()=>{
          const mark=cluster.marks[0]!;
          const previewOpen=(hoveredPreviewKey===cluster.key||focusedPreviewKey===cluster.key)&&dismissedPreviewKey!==cluster.key;
          return <div key={cluster.key} className="passage-margin-cluster" style={{top:cluster.top}}
            onMouseEnter={()=>{if(dismissedPreviewKey!==cluster.key)setHoveredPreviewKey(cluster.key);}}
            onMouseLeave={()=>{
              setHoveredPreviewKey(prev=>prev===cluster.key?null:prev);
              if(focusedPreviewKey!==cluster.key)setDismissedPreviewKey(prev=>prev===cluster.key?null:prev);
            }}
            onFocus={()=>{if(dismissedPreviewKey!==cluster.key)setFocusedPreviewKey(cluster.key);}}
            onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node)){
              setFocusedPreviewKey(prev=>prev===cluster.key?null:prev);
              if(hoveredPreviewKey!==cluster.key)setDismissedPreviewKey(prev=>prev===cluster.key?null:prev);
            }}}>
            <button type="button" className="passage-margin-marker" data-color={mark.color}
              aria-label={'查看选区笔记：'+mark.quote.slice(0,32)} onClick={()=>{setPeek(null);setHoveredPreviewKey(null);setFocusedPreviewKey(null);openNote(mark,mark);}}>
              <IconMessage size={13}/>
            </button>
            {previewOpen&&<div className="passage-margin-preview" role="tooltip">
              <div className="passage-margin-preview-quote" data-color={mark.color}>{mark.quote}</div>
              <div className="passage-margin-preview-note">{mark.note}</div>
            </div>}
          </div>;
        })():(()=>{
          const chooserOpen=openCluster===cluster.key||(hoveredCluster===cluster.key&&dismissedClusterKey!==cluster.key);
          return <div key={cluster.key} className="passage-margin-cluster" style={{top:cluster.top}} data-open={chooserOpen||undefined}
            onMouseEnter={()=>{if(dismissedClusterKey!==cluster.key)setHoveredCluster(cluster.key);}}
            onMouseLeave={()=>{setHoveredCluster(prev=>prev===cluster.key?null:prev);setDismissedClusterKey(prev=>prev===cluster.key?null:prev);}}
            onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node)){setOpenCluster(prev=>prev===cluster.key?null:prev);setHoveredCluster(prev=>prev===cluster.key?null:prev);}}}>
            <button type="button" className="passage-margin-marker is-cluster"
              aria-label={`查看此处 ${cluster.marks.length} 条选区笔记`} aria-expanded={chooserOpen}
              onClick={()=>{
                setDismissedClusterKey(null);
                setOpenCluster(prev=>{
                  if(prev===cluster.key){setHoveredCluster(null);return null;}
                  return cluster.key;
                });
              }}>
              <span>{cluster.marks.length}</span>
            </button>
            {chooserOpen&&<div className="passage-margin-chooser">
              {cluster.marks.map(mark=><button key={mark.id} type="button" onClick={()=>{setOpenCluster(null);setHoveredCluster(null);openNote(mark,mark);}}>
                <i data-color={mark.color} aria-hidden="true"/>
                <span><strong>{mark.quote.slice(0,26)}{mark.quote.length>26?'…':''}</strong><em>{mark.note}</em></span>
              </button>)}
            </div>}
          </div>;
        })())}
      </div>,
      body.current,
    )}
    {linkMessage&&<p className="passage-hint" role="status">{linkMessage}</p>}
    {owner&&!checking&&!workspaceOpen&&loadError&&<p className="passage-hint">{loadError} <button type="button" disabled={busy} onClick={()=>void reload()}>重新载入</button></p>}
    {showBar&&pick&&createPortal(<div ref={toolbar} role="group" aria-label="选中文字操作" className="passage-tools" data-reading-controls
      onMouseDown={event=>event.preventDefault()}
      onBlur={event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget as Node)&&!modal)clear();}}>
      {owner&&!checking&&<div className="passage-swatches" role="group" aria-label="高亮与下划线">
        {annotationColors.map((c,idx)=><Fragment key={c}>
          {idx===1&&<span className="passage-swatch-sep" aria-hidden="true"/>}
          <button type="button" className="passage-swatch" data-color={c} title={colors[c]} aria-label={colors[c]}
            aria-pressed={pick.mark?.color===c} disabled={disabled} onClick={()=>void saveColor(c)}><span>A</span></button>
        </Fragment>)}
      </div>}
      {owner&&!checking&&<button type="button" disabled={disabled} onClick={()=>openNote(pick.passage,pick.mark)}><IconMessage size={15}/>笔记</button>}
      {owner&&!checking?<div ref={toolbarMoreRef} className="passage-more">
        <button type="button" aria-label="更多操作" title="更多操作" aria-haspopup="menu" aria-expanded={toolbarMenuOpen}
          onClick={()=>setToolbarMenuOpen(v=>!v)}><IconMore size={15}/></button>
        {toolbarMenuOpen&&<div ref={toolbarMenuRef} role="menu" className="passage-menu" data-placement={toolbarMenuAbove?'top':undefined}>
          <button type="button" role="menuitem" onClick={()=>{
            const target=pick.passage;
            setToolbarMenuOpen(false);
            clear();
            onQuoteToArticle(target,bodyKey);
          }}>引用到整篇笔记</button>
          <button type="button" role="menuitem" data-passage-share disabled={busy} onClick={()=>{
            setToolbarMenuOpen(false);
            setModal({kind:'share',passage:pick.passage});
          }}><IconShare size={14}/>分享摘录</button>
          {!disabled&&pick.passage.quote.trim().length>=2&&<>
            <Link role="menuitem" to={'/admin/reader/research?article='+articleId} state={{research:'articles',selection:pick.passage.quote.slice(0,300)}}>相似段落</Link>
            <Link role="menuitem" to={'/admin/reader/research?article='+articleId} state={{research:'notes',selection:pick.passage.quote.slice(0,300)}}>相关笔记</Link>
          </>}
          {pick.mark&&<>
            <div className="passage-menu-sep" role="separator"/>
            <button type="button" role="menuitem" className="passage-menu-danger" disabled={disabled}
              onClick={()=>{setToolbarMenuOpen(false);openNote(pick.passage,pick.mark,false,true);}}>{deleteLabel(pick.mark)}</button>
          </>}
        </div>}
      </div>
      :<button type="button" data-passage-share disabled={busy} onClick={()=>setModal({kind:'share',passage:pick.passage})}><IconShare size={15}/>分享</button>}
    </div>,document.body)}
    {owner&&!checking&&peek&&createPortal(<div ref={peekRef} role="dialog" aria-modal="false" aria-label="选区笔记预览"
      className="passage-peek" data-reading-controls>
      <header className="passage-peek-head">
        <div className="passage-swatches" role="group" aria-label="更改划线样式">
          {annotationColors.map((c,idx)=><Fragment key={c}>
            {idx===1&&<span className="passage-swatch-sep" aria-hidden="true"/>}
            <button type="button" className="passage-swatch" data-color={c} title={colors[c]} aria-label={colors[c]}
              aria-pressed={peek.mark.color===c} disabled={disabled}
              onClick={()=>void saveColor(c,{passage:peek.mark,mark:peek.mark})}><span>A</span></button>
          </Fragment>)}
        </div>
        <button type="button" className="passage-close" aria-label="关闭预览" onClick={()=>setPeek(null)}><IconClose size={15}/></button>
      </header>
      <p className="passage-peek-body">{peek.mark.note}</p>
      <footer className="passage-peek-actions">
        <button type="button" className="note-window-btn primary" onClick={()=>{const m=peek.mark;setPeek(null);openNote(m,m);}}>编辑笔记</button>
        <button type="button" className="note-window-btn" onClick={()=>{const m=peek.mark;setPeek(null);onQuoteToArticle(m,m.bodyKey);}}>引用到整篇</button>
        <button type="button" className="note-window-btn passage-peek-danger" onClick={()=>{const m=peek.mark;setPeek(null);openNote(m,m,false,true);}}>删除</button>
      </footer>
    </div>,document.body)}
    {owner&&!checking&&workspaceOpen&&portalHost&&!currentEditing&&createPortal(<div className="passage-list-pane">
      <div className="note-window-subbar">
        <div className="passage-filter-pills" role="group" aria-label="筛选划线">
          <button type="button" aria-pressed={listFilter==='all'} onClick={()=>setListFilter('all')}>全部</button>
          <button type="button" aria-pressed={listFilter==='noted'} disabled={notedCount===0} onClick={()=>setListFilter('noted')}>有笔记</button>
          <button type="button" aria-pressed={listFilter==='highlight'} disabled={highlightOnlyCount===0} onClick={()=>setListFilter('highlight')}>仅划线</button>
        </div>
      </div>
      <div className="note-window-scroll">
        {!loading&&!loadError&&drafts.length>0&&<section className="passage-drafts-box">
          <h3>本机未同步的选区笔记</h3>
          <ul className="passage-entries">{drafts.filter((draft,index)=>drafts.findIndex(item=>samePassage(item.target,draft.target))===index)
            .map(({target})=><li key={target.bodyKey+':'+target.start+':'+target.end} data-color={target.color}>
              <blockquote>{target.quote}</blockquote>
              <div className="passage-entry-actions">{target.bodyKey!==bodyKey&&<span className="passage-entry-badge">原文已更新</span>}
                <button type="button" data-passage-draft={target.bodyKey+':'+target.start+':'+target.end} onClick={()=>openNote(target,marks.find(item=>samePassage(item,target)),true)}>查看草稿</button>
              </div>
            </li>)}</ul>
        </section>}
        {loading?<p role="status">正在载入划线…</p>:loadError?<p role="alert" className="passage-alert">{loadError} <button type="button" className="passage-reload" disabled={busy} onClick={()=>void reload()}>重新载入</button></p>
          :filteredMarks.length?<PassageList
            marks={filteredMarks}
            bodyKey={bodyKey}
            onLocate={mark=>{
              if(locateMark(mark,false))setListIssue('');
              else setListIssue(mark.bodyKey===bodyKey?'这段文字目前无法定位，可展开正文中的代码块后重试。':'新版正文中未找到唯一可见的相同选段，已保留早前摘录。');
            }}
            onEdit={mark=>openNote(mark,mark,true)}
            onQuoteToArticle={mark=>onQuoteToArticle(mark,mark.bodyKey)}
            onDelete={mark=>openNote(mark,mark,true,true)}
          />:<p className="note-window-hint">{visible.length?'当前筛选下没有内容。':'本文还没有划线。选中正文即可高亮、写笔记或引用到整篇笔记。'}</p>}
        {listIssue&&<p role="status" className="passage-hint">{listIssue}</p>}
      </div>
    </div>,portalHost)}
    {modal?.kind==='share'&&<PassageDialog title="分享这段文字" returnTo={body} onClose={()=>{setModal(null);resume();}}>
      <PassageShare quote={modal.passage.quote} title={title} credit={credit} url={passageUrl(bodyKey,modal.passage)}/>
    </PassageDialog>}
    {editing&&session&&<PassageNote key={editing.key} base={base} session={session} selection={editing} body={body}
      portalHost={portalHost} headerActionsHost={headerActionsHost} visible={workspaceOpen&&currentEditing}
      canLocate={editing.target.bodyKey===bodyKey} checking={checking} reload={read} onSaved={saved}
      onDirtyChange={onDirtyChange} onDeletingChange={setInDeleteDialog} onEnsureVisible={onOpenPassages}
      onCancelPendingSwitch={()=>{pendingSwitchRef.current=null;}}
      onBridgeChange={setBridge} onClose={closePassageEditor}
      onLocate={()=>{
        const targetMark=editing.mark??visible.find(m=>samePassage(m,editing.target));
        if(targetMark){locateMark(targetMark,false);}
        else{locateHash(`#passage-${editing.target.bodyKey}-${editing.target.start}-${editing.target.end}`,true);}
      }}
      onQuoteToArticle={onQuoteToArticle}
      onDeleted={mark=>{
        setMarks(items=>items.filter(item=>item.id!==mark.id));
        setFeedback({text:mark.note.trim()?'划线及笔记已删除':'划线已删除'});
        setEditing(null);
        setInDeleteDialog(false);
        if(editingFromListRef.current&&workspaceOpenRef.current)restoreListFocus();
      }}/>}
  </>;
}
