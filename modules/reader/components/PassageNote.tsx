import {useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {ownerRequest} from '../client.ts';
import {annotationNoteLimit,type PassageAnnotation} from '../contracts.ts';
import type {NoteSession} from './article-note.ts';
import {colors,createPassageNote,deleteLabel,type PassageNoteView,type Selection} from './passage-note.ts';
import PassageDialog from './PassageDialog.tsx';

interface Props {
  base:string;
  session:NoteSession;
  selection:Selection;
  body:RefObject<HTMLElement|null>;
  checking:boolean;
  reload:()=>Promise<PassageAnnotation[]>;
  onSaved:(mark:PassageAnnotation)=>void;
  onDeleted:(mark:PassageAnnotation)=>void;
  onClose:()=>void;
  onDirtyChange:(dirty:boolean)=>void;
}

export default function PassageNote({base,session,selection,body,checking,reload,onSaved,onDeleted,onClose,onDirtyChange}:Props){
  const editor=useRef<ReturnType<typeof createPassageNote>|null>(null);
  const [view,setView]=useState<PassageNoteView|null>(null);
  const [closing,setClosing]=useState(false),[deleting,setDeleting]=useState(!!selection.deleting);
  const [removing,setRemoving]=useState(false),[deleteError,setDeleteError]=useState(false);
  const field=useRef<HTMLTextAreaElement>(null),caret=useRef<{start:number;end:number;scroll:number}|null>(null);
  useLayoutEffect(()=>{
    const control=createPassageNote(base,session,selection,reload,onSaved,setView);
    editor.current=control;
    return ()=>{control.dispose();editor.current=null;};
  },[base,session,selection]);
  useLayoutEffect(()=>{
    onDirtyChange(!!view?.dirty||removing);
    return ()=>onDirtyChange(false);
  },[view?.dirty,removing,onDirtyChange]);
  useLayoutEffect(()=>{
    if(!closing||!view||view.saving)return;
    if(view.problem)setClosing(false);
    else if(!view.dirty||!view.text.trim())onClose();
  },[closing,view,onClose]);
  useLayoutEffect(()=>{
    const input=field.current;
    if(!input)return;
    if(caret.current){
      input.setSelectionRange(caret.current.start,caret.current.end);
      input.scrollTop=caret.current.scroll;
    }
    // Session checks hide the dialog before a pending selectionchange can fire.
    return ()=>{caret.current={start:input.selectionStart,end:input.selectionEnd,scroll:input.scrollTop};};
  },[checking,deleting,!!view]);

  const control=editor.current;
  if(!control||!view||checking)return null;
  const {saved,text,dirty,saving,problem,comparing,review,recovery}=view;
  const {mark}=saved;
  const clearing=!!saved.text.trim()&&!text.trim();
  const finish=()=>{
    if(comparing)return;
    if(problem){
      if(!window.confirm('笔记尚未保存，确定放弃当前修改并关闭？'))return;
      control.adopt();
    }else if(saving||(dirty&&text.trim())){
      setClosing(true);
      control.flush();
      return;
    }
    onClose();
  };
  const cancelDelete=()=>{
    if(removing)return;
    if(selection.deleting&&!deleteError){onClose();return;}
    if(deleteError)void control.compare();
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

  const status=comparing?'载入中…':problem?'待核对':saving?'保存中…':clearing?'关闭将保留原笔记':dirty?'未保存':
    recovery?'有草稿':saved.text?'已保存':saved.version>(selection.mark?.version??0)?'笔记已清除，划线已保留':'停笔 1 秒后自动保存';
  const message=problem==='compare'?'暂时无法载入，请重试。':review?'请核对后选择保留哪份内容。':
    problem==='conflict'?'划线已在另一窗口变更，请重新载入核对。':'保存结果未确认，请重新载入核对。';
  return <PassageDialog key="note" title="选区笔记" returnTo={body} onClose={finish} onSave={()=>{if(!problem)control.saveNow();}}>
    <div className="passage-panel">
      <blockquote>{selection.target.quote}</blockquote>
      <label className="passage-field">笔记内容<textarea ref={field} data-initial-focus maxLength={annotationNoteLimit} value={text}
        onCompositionStart={()=>control.composition(true)} onCompositionEnd={()=>control.composition(false)}
        onChange={event=>{setClosing(false);control.edit(event.target.value);}}/></label>
      <div className="passage-note-meta">
        <span role="status">{status}</span>
        {saved.text.trim()&&text.trim()&&!problem&&<button type="button" disabled={saving||comparing}
          onClick={()=>{control.edit('');field.current?.focus();}}>清空笔记</button>}
        <span className="passage-counter">{text.length} / {annotationNoteLimit}</span>
      </div>
      {dirty&&view.localFailed&&text.trim()&&<p role="alert">无法在本机暂存草稿，请等笔记保存成功后再离开。</p>}
      {recovery&&<div className="passage-compare">
        <h3>本机有一份未同步的草稿</h3>
        <p tabIndex={0}>{recovery.text}</p>
        <div className="passage-actions">
          <button type="button" onClick={()=>{control.recover(recovery);field.current?.focus();}}>恢复草稿</button>
          <button type="button" onClick={()=>{if(window.confirm('放弃这份本机草稿？已保存的笔记不受影响。'))control.discard(recovery);}}>放弃草稿</button>
        </div>
      </div>}
      {problem&&<p role="alert">{message} {!review&&<button type="button" className="passage-reload" disabled={comparing}
        onClick={()=>void control.compare()}>{comparing?'载入中…':'重新载入'}</button>}</p>}
      {review&&<div className="passage-compare">
        <h3>服务端已保存内容{mark&&' · '+colors[mark.color]}</h3>
        <p tabIndex={0}>{mark?(mark.note||'尚无笔记'):'这段选文目前没有划线。'}</p>
        <button type="button" className="passage-reload" onClick={()=>{
          if(window.confirm('放弃当前草稿，采用已保存的内容？'))control.adopt();
        }}>{mark?'采用已保存的笔记':'放弃修改'}</button>
      </div>}
      <div className="passage-actions">
        {mark&&!problem&&<button type="button" className="passage-remove" disabled={saving||comparing}
          onClick={()=>{control.pause(true);setDeleting(true);}}>{deleteLabel(mark)}</button>}
        {clearing?<button type="button" disabled={saving||comparing||!!problem&&!review} onClick={control.clearPassage}>清除笔记并保留划线</button>
          :review?<button type="button" className="primary" disabled={!text.trim()} onClick={control.saveNow}>{mark?'用当前草稿覆盖':'重新创建划线并保存'}</button>
          :!problem&&<button type="button" disabled={!dirty||saving||comparing} title="立即保存 (Ctrl+S / ⌘S)"
            aria-keyshortcuts="Control+s Meta+s" onClick={control.saveNow}>立即保存</button>}
        {!review&&<button type="button" className={problem?undefined:'primary'} disabled={comparing||closing}
          onClick={finish}>{problem?'放弃修改并关闭':'完成'}</button>}
      </div>
    </div>
  </PassageDialog>;
}
