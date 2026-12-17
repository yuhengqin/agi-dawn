import {Fragment,useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {IconCheck,IconMore,IconSave} from '../../../apps/web/app/components/icons.tsx';
import {toast} from '../../../apps/web/app/features/admin/toast.tsx';
import {ownerRequest} from '../client.ts';
import {annotationColors,annotationNoteLimit,type AnnotationColor,type Passage,type PassageAnnotation} from '../contracts.ts';
import type {NoteSession} from './article-note.ts';
import {colors,createPassageNote,deleteLabel,type PassageNoteView,type Selection} from './passage-note.ts';
import PassageDialog from './PassageDialog.tsx';

export interface PassageEditorBridge {
  status:string;
  attention:boolean;
  dirty:boolean;
  hasProblem:boolean;
  saving:boolean;
  comparing:boolean;
  color:AnnotationColor;
  flush:()=>void;
  flushAndNotify:()=>void;
  saveNow:()=>void;
  changeColor:(color:AnnotationColor,createIfUnmarked?:boolean)=>void;
  requestDelete:()=>void;
  focus:()=>void;
  finish:(target?:'done'|'back'|'close')=>void;
  abandon:(reason?:'close'|'switch')=>'closed'|'pending'|'cancelled';
}

interface Props {
  base:string;
  session:NoteSession;
  selection:Selection;
  body:RefObject<HTMLElement|null>;
  portalHost:HTMLElement|null;
  headerActionsHost:HTMLElement|null;
  visible:boolean;
  canLocate:boolean;
  checking:boolean;
  reload:()=>Promise<PassageAnnotation[]>;
  onSaved:(mark:PassageAnnotation)=>void;
  onDeleted:(mark:PassageAnnotation)=>void;
  onClose:(reason:'done'|'back'|'close'|'switch')=>void;
  onDirtyChange:(dirty:boolean)=>void;
  onDeletingChange:(deleting:boolean)=>void;
  onEnsureVisible:()=>void;
  onCancelPendingSwitch:()=>void;
  onBridgeChange:(bridge:PassageEditorBridge|null)=>void;
  onLocate:()=>void;
  onQuoteToArticle:(passage:Passage,bodyKey:string)=>void;
}

export default function PassageNote({
  base,session,selection,body,portalHost,headerActionsHost,visible,canLocate,checking,reload,
  onSaved,onDeleted,onClose,onDirtyChange,onDeletingChange,onEnsureVisible,onCancelPendingSwitch,
  onBridgeChange,onLocate,onQuoteToArticle,
}:Props){
  const initialSelection=useRef(selection);
  const deleteOnlyRef=useRef(!!selection.startDeleting);
  const editor=useRef<ReturnType<typeof createPassageNote>|null>(null);
  const [view,setView]=useState<PassageNoteView|null>(null);
  const [closingReason,setClosingReason]=useState<'done'|'back'|'close'|'switch'|null>(null);
  const [deleting,setDeleting]=useState(!!selection.startDeleting);
  const [pendingDelete,setPendingDelete]=useState(false);
  const [removing,setRemoving]=useState(false),[deleteError,setDeleteError]=useState(false);
  const [quoteExpanded,setQuoteExpanded]=useState(false),[quoteOverflow,setQuoteOverflow]=useState(false);
  const [menuOpen,setMenuOpen]=useState(false),[menuAbove,setMenuAbove]=useState(false);
  const [justSaved,setJustSaved]=useState(false);
  const field=useRef<HTMLTextAreaElement>(null),quoteRef=useRef<HTMLQuoteElement>(null);
  const menuRef=useRef<HTMLDivElement>(null),menuPanelRef=useRef<HTMLDivElement>(null);
  const caret=useRef<{start:number;end:number;scroll:number}|null>(null);
  const autoSavedRef=useRef(false),manualSaveRef=useRef(false),clearingSaveRef=useRef(false),notifyAfterFlushRef=useRef(false);
  const onSavedRef=useRef(onSaved);onSavedRef.current=onSaved;

  useLayoutEffect(()=>{
    const sel=initialSelection.current;
    const control=createPassageNote(base,session,sel,reload,next=>{
      if(clearingSaveRef.current){
        clearingSaveRef.current=false;
        autoSavedRef.current=false;
        notifyAfterFlushRef.current=false;
        toast('已清除笔记','ok');
      }else if(manualSaveRef.current){
        manualSaveRef.current=false;
        autoSavedRef.current=false;
        notifyAfterFlushRef.current=false;
        setJustSaved(true);
        toast('已保存','ok');
      }else if(notifyAfterFlushRef.current){
        notifyAfterFlushRef.current=false;
        autoSavedRef.current=false;
        toast('已为您自动保存','ok');
      }else{
        autoSavedRef.current=true;
      }
      onSavedRef.current(next);
    },setView);
    editor.current=control;
    deleteOnlyRef.current=!!sel.startDeleting;
    setDeleting(!!sel.startDeleting);
    setPendingDelete(false);
    setClosingReason(null);
    setDeleteError(false);
    setRemoving(false);
    setQuoteExpanded(false);
    setMenuOpen(false);
    setJustSaved(false);
    autoSavedRef.current=false;
    manualSaveRef.current=false;
    clearingSaveRef.current=false;
    notifyAfterFlushRef.current=false;
    return ()=>{control.dispose();editor.current=null;onBridgeChange(null);};
  },[base,session]);

  useEffect(()=>{
    if(!justSaved)return;
    const timer=window.setTimeout(()=>setJustSaved(false),1500);
    return ()=>window.clearTimeout(timer);
  },[justSaved]);

  useEffect(()=>{
    if(view?.problem){
      manualSaveRef.current=false;
      clearingSaveRef.current=false;
      notifyAfterFlushRef.current=false;
      autoSavedRef.current=false;
    }
  },[view?.problem]);

  useLayoutEffect(()=>{
    onDeletingChange(deleting);
    return ()=>onDeletingChange(false);
  },[deleting,onDeletingChange]);

  useLayoutEffect(()=>{
    onDirtyChange(!!view?.dirty||removing);
    return ()=>onDirtyChange(false);
  },[view?.dirty,removing,onDirtyChange]);

  useEffect(()=>{
    if(!visible&&!deleting&&(closingReason||pendingDelete)){
      setClosingReason(null);
      setPendingDelete(false);
      onCancelPendingSwitch();
    }
  },[visible,deleting,closingReason,pendingDelete,onCancelPendingSwitch]);

  useLayoutEffect(()=>{
    if(!pendingDelete||!view||view.saving)return;
    setPendingDelete(false);
    if(!view.problem&&view.saved.mark){
      editor.current?.pause(true);
      setDeleting(true);
    }
  },[pendingDelete,view?.saving,view?.problem,view?.saved.mark]);

  useLayoutEffect(()=>{
    if(!closingReason||!view||view.saving)return;
    if(view.problem){
      setClosingReason(null);
      onCancelPendingSwitch();
    }else if(!view.dirty||(!view.text.trim()&&!view.colorDirty)){
      const reason=closingReason;
      setClosingReason(null);
      onClose(reason);
    }
  },[closingReason,view,onClose,onCancelPendingSwitch]);

  useLayoutEffect(()=>{
    const input=field.current;
    if(!input||!visible||checking||deleting||!portalHost)return;
    input.focus({preventScroll:true});
    if(caret.current){
      input.setSelectionRange(caret.current.start,caret.current.end);
      input.scrollTop=caret.current.scroll;
    }
    return ()=>{caret.current={start:input.selectionStart,end:input.selectionEnd,scroll:input.scrollTop};};
  },[checking,deleting,visible,!!view,portalHost]);

  useLayoutEffect(()=>{
    const el=quoteRef.current;
    if(!el||!visible||quoteExpanded){if(!quoteExpanded)setQuoteOverflow(false);return;}
    const check=()=>setQuoteOverflow(el.scrollHeight>el.clientHeight+2);
    check();
    const observer=new ResizeObserver(check);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[visible,quoteExpanded,selection.target.quote,view?.color]);

  useEffect(()=>{
    if(!menuOpen)return;
    const onDown=(event:PointerEvent)=>{
      if(event.target instanceof Node&&menuRef.current?.contains(event.target))return;
      setMenuOpen(false);
    };
    const onKey=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&!event.isComposing){
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown',onDown);
    document.addEventListener('keydown',onKey,true);
    return ()=>{document.removeEventListener('pointerdown',onDown);document.removeEventListener('keydown',onKey,true);};
  },[menuOpen]);

  useLayoutEffect(()=>{
    if(!menuOpen){setMenuAbove(false);return;}
    const updatePlacement=()=>{
      const trigger=menuRef.current,panel=menuPanelRef.current;
      if(!trigger||!panel)return;
      const tRect=trigger.getBoundingClientRect(),pRect=panel.getBoundingClientRect();
      setMenuAbove(tRect.bottom+pRect.height+8>window.innerHeight&&tRect.top-pRect.height-8>=8);
    };
    updatePlacement();
    const observer=new ResizeObserver(updatePlacement);
    if(menuPanelRef.current)observer.observe(menuPanelRef.current);
    window.addEventListener('scroll',updatePlacement,true);
    window.addEventListener('resize',updatePlacement);
    return ()=>{observer.disconnect();window.removeEventListener('scroll',updatePlacement,true);window.removeEventListener('resize',updatePlacement);};
  },[menuOpen]);

  const control=editor.current;
  const finish=(reason:'done'|'back'|'close')=>{
    if(!control||!view)return;
    if(view.comparing)return;
    if(view.problem){
      if(!window.confirm('笔记尚未保存，确定放弃当前修改并关闭？'))return;
      autoSavedRef.current=false;
      notifyAfterFlushRef.current=false;
      control.adopt();
      onClose(reason);
      return;
    }
    if(view.saving||(view.dirty&&(view.text.trim()||view.colorDirty))){
      notifyAfterFlushRef.current=true;
      setClosingReason(reason);
      control.flush();
      return;
    }
    if(autoSavedRef.current){
      autoSavedRef.current=false;
      toast('已为您自动保存','ok');
    }
    onClose(reason);
  };

  useLayoutEffect(()=>{
    if(!control||!view){onBridgeChange(null);return;}
    const {saved,text,dirty,saving,problem,comparing,recovery,color,colorDirty}=view;
    const clearing=!!saved.text.trim()&&!text.trim();
    const status=comparing?'载入中…':problem?'待核对':saving?'保存中…':clearing?'保留原笔记':recovery?'有草稿':'';
    const canManualSave=dirty&&!saving&&!comparing&&!problem&&(!!text.trim()||colorDirty);
    onBridgeChange({
      status,
      attention:!!problem||!!recovery,
      dirty,
      hasProblem:!!problem,
      saving,
      comparing,
      color,
      flush:()=>{if(!problem)control.flush();},
      flushAndNotify:()=>{
        if(problem)return;
        if(saving||(dirty&&(text.trim()||colorDirty))){
          notifyAfterFlushRef.current=true;
          control.flush();
        }else if(autoSavedRef.current){
          autoSavedRef.current=false;
          toast('已为您自动保存','ok');
        }
      },
      saveNow:()=>{
        if(!canManualSave)return;
        manualSaveRef.current=true;
        control.saveNow();
      },
      changeColor:(nextColor,createIfUnmarked)=>{if(!comparing&&!problem)control.changeColor(nextColor,createIfUnmarked);},
      requestDelete:()=>{
        if(view.comparing)return;
        if(view.saving){setPendingDelete(true);return;}
        if(view.saved.mark){control.pause(true);setDeleting(true);}
      },
      focus:()=>{setClosingReason(null);setPendingDelete(false);notifyAfterFlushRef.current=false;setJustSaved(false);field.current?.focus({preventScroll:true});},
      finish:(target='done')=>finish(target==='back'?'back':target==='close'?'close':'done'),
      abandon:(reason='close')=>{
        if(view.comparing)return 'cancelled';
        if(view.problem){
          if(!window.confirm('笔记尚未保存，确定放弃当前修改并关闭？'))return 'cancelled';
          autoSavedRef.current=false;
          notifyAfterFlushRef.current=false;
          control.adopt();
          return 'closed';
        }
        if(view.saving||(view.dirty&&(view.text.trim()||colorDirty))){
          notifyAfterFlushRef.current=true;
          setClosingReason(reason);
          control.flush();
          return 'pending';
        }
        if(autoSavedRef.current){
          autoSavedRef.current=false;
          toast('已为您自动保存','ok');
        }
        return 'closed';
      },
    });
  },[control,view]);

  if(!control||!view||checking)return null;
  const {saved,text,dirty,saving,problem,comparing,review,recovery,color,colorDirty}=view;
  const {mark}=saved;
  const clearing=!!saved.text.trim()&&!text.trim();
  const message=problem==='compare'?'暂时无法载入，请重试。':review?'请核对后选择保留哪份内容。':
    problem==='conflict'?'划线已在另一窗口变更，请重新载入核对。':'保存结果未确认，请重新载入核对。';

  const cancelDelete=()=>{
    if(removing)return;
    if(deleteOnlyRef.current&&!deleteError){onClose('close');return;}
    deleteOnlyRef.current=false;
    if(deleteError){onEnsureVisible();void control.compare();}
    control.pause(false);
    setDeleting(false);
    setDeleteError(false);
  };

  if(deleting&&mark){
    const remove=async()=>{
      setRemoving(true);
      try{
        const result=await ownerRequest<{deleted:boolean}>(base+'/'+mark.id,'DELETE',{expectedVersion:mark.version},
          {csrf:session.csrf,signal:AbortSignal.timeout(15000)});
        if(result.deleted!==true)throw new Error('删除结果不明');
        if(!editor.current||session.signal.aborted)return;
        control.adopt();
        onDeleted(mark);
      }catch{
        if(editor.current&&!session.signal.aborted){setDeleteError(true);setRemoving(false);}
      }
    };
    return <PassageDialog key="delete" title={deleteLabel(mark)} returnTo={body} onClose={cancelDelete}>
      <div className="passage-panel">
        <blockquote>{mark.quote}</blockquote>
        <p>{mark.note.trim()?'这段划线和附在上面的笔记将一起删除。':'删除这段文字上的划线？'}{dirty&&'未保存的修改也会丢失。'}</p>
        {deleteError&&<p role="alert">删除结果未确认，请重新载入核对。</p>}
        <div className="passage-actions">
          <button type="button" data-initial-focus disabled={removing} onClick={cancelDelete}>取消</button>
          {deleteError?<button type="button" className="primary" onClick={cancelDelete}>重新载入</button>
            :<button type="button" className="primary" disabled={removing} onClick={()=>void remove()}>确认删除</button>}
        </div>
      </div>
    </PassageDialog>;
  }

  if(!portalHost||!visible)return null;
  const canSave=dirty&&!saving&&!comparing&&!problem&&(!!text.trim()||colorDirty);
  const saveTip=saving?'保存中…':justSaved?'已保存':canSave?'立即保存 (Ctrl+S)':'已同步 (Ctrl+S)';
  const headerActions=headerActionsHost&&createPortal(<>
    <span className="note-tip-wrap" data-tip={saveTip}>
      <button type="button" className="note-icon-btn" aria-label="立即保存" aria-keyshortcuts="Control+s Meta+s"
        disabled={!canSave} data-dirty={canSave?'true':undefined} data-saved={justSaved?'true':undefined}
        onClick={()=>{manualSaveRef.current=true;control.saveNow();}}>
        {justSaved?<IconCheck size={16}/>:<IconSave size={16}/>}
      </button>
    </span>
    <div ref={menuRef} className="passage-more">
      <span className="note-tip-wrap" data-tip={menuOpen?undefined:'更多操作'}>
        <button type="button" className="note-icon-btn" aria-label="更多操作"
          aria-haspopup="menu" aria-expanded={menuOpen} onClick={()=>setMenuOpen(v=>!v)}><IconMore size={16}/></button>
      </span>
      {menuOpen&&<div ref={menuPanelRef} role="menu" className="passage-menu" data-placement={menuAbove?'top':undefined}>
        <button type="button" role="menuitem" onClick={()=>{setMenuOpen(false);onQuoteToArticle({...initialSelection.current.target},initialSelection.current.target.bodyKey);}}>引用到整篇笔记</button>
        {mark&&!problem&&<>
          <div className="passage-menu-sep" role="separator"/>
          {saved.text.trim()&&<button type="button" role="menuitem" disabled={saving||comparing} onClick={()=>{
            setMenuOpen(false);
            if(dirty&&text.trim()&&text!==saved.text&&!window.confirm('当前还有未保存的笔记修改，确定清除已保存的选区笔记（仅保留划线）？'))return;
            clearingSaveRef.current=true;
            control.edit('');
            control.clearPassage();
          }}>仅删除笔记（保留划线）</button>}
          <button type="button" role="menuitem" className="passage-menu-danger" disabled={saving||comparing} onClick={()=>{
            setMenuOpen(false);
            if(saving){setPendingDelete(true);return;}
            control.pause(true);
            setDeleting(true);
          }}>{deleteLabel(mark)}</button>
        </>}
      </div>}
    </div>
  </>,headerActionsHost);

  return <>{headerActions}{createPortal(<div className="passage-editor-pane">
    <div className="passage-quote-card" data-color={color} data-expanded={quoteExpanded||undefined} data-overflow={quoteOverflow||undefined}>
      <blockquote ref={quoteRef}>{selection.target.quote}</blockquote>
      <div className="passage-quote-footer">
        <div className="passage-swatches" role="group" aria-label="划线样式">
          {annotationColors.map((c,idx)=><Fragment key={c}>
            {idx===1&&<span className="passage-swatch-sep" aria-hidden="true"/>}
            <button type="button" className="passage-swatch" data-color={c} title={colors[c]} aria-label={colors[c]}
              aria-pressed={color===c} disabled={comparing||!!problem} onClick={()=>control.changeColor(c)}><span>A</span></button>
          </Fragment>)}
        </div>
        {(quoteOverflow||quoteExpanded||canLocate)&&<div className="passage-quote-actions">
          {(quoteOverflow||quoteExpanded)&&<button type="button" className="passage-inline-link" onClick={()=>setQuoteExpanded(v=>!v)}>
            {quoteExpanded?'收起引文':`展开全文（${selection.target.quote.length} 字）`}
          </button>}
          {canLocate&&<button type="button" className="passage-inline-link" onClick={onLocate}>定位原文</button>}
        </div>}
      </div>
    </div>
    {clearing&&!problem&&<div className="passage-inline-hint">
      <span>内容已清空：关闭将保留原笔记。</span>
      <button type="button" className="passage-inline-link" disabled={saving||comparing} onClick={()=>{clearingSaveRef.current=true;control.clearPassage();}}>仅删除笔记（保留划线）</button>
    </div>}
    {dirty&&view.localFailed&&text.trim()&&<p role="alert" className="passage-alert">无法在本机暂存草稿，请等笔记保存成功后再离开。</p>}
    {recovery&&<div className="passage-compare">
      <h3>本机有一份未同步的草稿</h3>
      <p tabIndex={0}>{recovery.text}</p>
      <div className="passage-actions">
        <button type="button" className="note-window-btn" onClick={()=>{control.recover(recovery);field.current?.focus();}}>恢复草稿</button>
        <button type="button" className="note-window-btn" onClick={()=>{if(window.confirm('放弃这份本机草稿？已保存的笔记不受影响。'))control.discard(recovery);}}>放弃草稿</button>
      </div>
    </div>}
    {problem&&<p role="alert" className="passage-alert">{message} {!review&&<button type="button" className="passage-reload" disabled={comparing}
      onClick={()=>void control.compare()}>{comparing?'载入中…':'重新载入'}</button>}</p>}
    {review&&<div className="passage-compare">
      <h3>服务端已保存内容{mark&&' · '+colors[mark.color]}</h3>
      <p tabIndex={0}>{mark?(mark.note||'尚无笔记'):'这段选文目前没有划线。'}</p>
      <div className="passage-actions">
        <button type="button" className="note-window-btn" onClick={()=>{
          if(window.confirm('放弃当前草稿，采用已保存的内容？'))control.adopt();
        }}>{mark?'采用已保存的笔记':'放弃修改'}</button>
        <button type="button" className="note-window-btn primary" disabled={(!text.trim()&&!(mark&&colorDirty))||saving||comparing} onClick={()=>{manualSaveRef.current=true;control.overwrite();}}>
          {mark?'用当前草稿覆盖':'重新创建划线并保存'}
        </button>
      </div>
    </div>}
    <label className="passage-editor-field"><span className="sr-only">笔记内容</span>
      <textarea ref={field} data-initial-focus maxLength={annotationNoteLimit} value={text}
        placeholder="写下针对这段文字的想法…（停笔 1 秒自动保存）"
        onCompositionStart={()=>control.composition(true)} onCompositionEnd={()=>control.composition(false)}
        onChange={event=>{setClosingReason(null);setPendingDelete(false);notifyAfterFlushRef.current=false;setJustSaved(false);onCancelPendingSwitch();control.edit(event.target.value);}}/>
    </label>
    <div className="passage-editor-foot"><span className="passage-counter">{text.length} / {annotationNoteLimit}</span></div>
  </div>,portalHost)}</>;
}
