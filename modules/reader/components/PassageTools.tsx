import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Link} from 'react-router';
import type {ArticlePassages} from '@agidawn/web/modules';
import {IconMessage,IconShare} from '../../../apps/web/app/components/icons.tsx';
import {ownerRequest,OwnerRequestError} from '../client.ts';
import {annotationColors,annotationNoteLimit,annotationQuoteLimit,type AnnotationColor,type Passage,type PassageAnnotation} from '../contracts.ts';
import PassageDialog from './PassageDialog.tsx';
import PassageShare from './PassageShare.tsx';
import PassageEntries from './PassageEntries.tsx';
import {noteReviewHref} from '../library-navigation.ts';
import {passageUrl} from './passage-text.ts';
import {usePassageSelection,usePassageToolbar} from './usePassageSelection.ts';
import './passages.css';

const colors:Record<AnnotationColor,string>={yellow:'黄色马克笔',pink:'粉色下划线',blue:'蓝色下划线',ink:'墨色下划线'};
const empty:PassageAnnotation[]=[];
interface Editor {
  passage:Passage; bodyKey:string; mark?:PassageAnnotation; color:AnnotationColor; draft:string;
  error?:string; compare?:string; review?:boolean; fromList?:boolean;
}
type Panel={kind:'note';editor:Editor}|{kind:'discard';editor:Editor}|{kind:'delete';editor:Editor;fromEditor?:boolean}|{kind:'list';issue?:string}|{kind:'share';passage:Passage};
type Props=ArticlePassages&{articleId:string;base:string;owner:boolean;checking:boolean;onDirtyChange:(dirty:boolean)=>void;onArticleNote:()=>void};
const expired=(err:unknown)=>err instanceof OwnerRequestError&&err.status===401;
const deleteLabel=(mark?:PassageAnnotation)=>mark?.note.trim()?'删除划线及笔记':'删除划线';

export default function PassageTools({articleId,body,actionHost,bodyKey,title,credit,base,owner,checking,onDirtyChange,onArticleNote}:Props){
  const [marks,setMarks]=useState<PassageAnnotation[]>(empty),[loading,setLoading]=useState(owner),[loadError,setLoadError]=useState(false);
  const [panel,setPanel]=useState<Panel|null>(null),[busy,setBusy]=useState(false);
  const [color,setColor]=useState<AnnotationColor>('yellow');
  const [feedback,setFeedback]=useState<{text:string}|null>(null);
  const alive=useRef(true),working=useRef(false);
  const visible=owner&&!checking?marks:empty;
  const {pick,clear,resume,toolbar,linkMessage,noteAnchors,locateMark}=usePassageSelection(body,bodyKey,visible,!!panel||busy);
  const showBar=!!pick&&!panel;
  usePassageToolbar(toolbar,pick,showBar);
  const read=(signal?:AbortSignal)=>ownerRequest<{items:PassageAnnotation[]}>(base,'GET',undefined,{signal});
  useEffect(()=>{
    alive.current=true;
    const abort=new AbortController();
    if(owner)read(abort.signal).then(({items})=>{if(!abort.signal.aborted)setMarks(items);})
      .catch(err=>{if(!abort.signal.aborted&&!expired(err))setLoadError(true);})
      .finally(()=>{if(!abort.signal.aborted)setLoading(false);});
    return ()=>{alive.current=false;abort.abort();};
  },[base,owner]);
  useEffect(()=>{
    if(!feedback)return;
    const timer=setTimeout(()=>setFeedback(null),4000);
    return ()=>clearTimeout(timer);
  },[feedback]);
  const close=()=>{
    if(working.current)return;
    if(panel?.kind==='discard'){setPanel({kind:'note',editor:panel.editor});return;}
    if(panel?.kind==='note'&&panel.editor.draft!==(panel.editor.mark?.note??'')){setPanel({kind:'discard',editor:panel.editor});return;}
    if(panel?.kind==='share'){setPanel(null);resume();return;}
    if(panel?.kind==='delete'&&panel.fromEditor){setPanel({kind:'note',editor:panel.editor});return;}
    if(panel?.kind==='note'&&panel.editor.fromList){setPanel({kind:'list'});return;}
    setPanel(null);clear();
  };
  const editorFor=(passage:Passage,mark?:PassageAnnotation):Editor=>({
    passage,bodyKey:mark?.bodyKey??bodyKey,mark,color:mark?.color??color,draft:mark?.note??'',
  });
  const write=async(editor:Editor,operation:'highlight'|'note'|'delete')=>{
    if(!owner)return;
    if(working.current)return;
    if(editor.passage.quote.length>annotationQuoteLimit){
      setPanel({kind:'note',editor:{...editor,error:'这段选文太长，请缩短到 20,000 字符以内。'}});return;
    }
    const {mark}=editor;
    working.current=true;setBusy(true);setFeedback(null);
    try{
      if(operation==='delete'){
        if(!mark)return;
        await ownerRequest(base+'/'+mark.id,'DELETE',{expectedVersion:mark.version});
        if(alive.current){
          setMarks(items=>items.filter(item=>item.id!==mark.id));
          setFeedback({text:mark.note.trim()?'划线及笔记已删除':'划线已删除'});
        }
      }else{
        const fields={color:editor.color,note:editor.draft.trim()?editor.draft:''};
        const next=mark
          ?await ownerRequest<PassageAnnotation>(base+'/'+mark.id,'PATCH',{...fields,expectedVersion:mark.version})
          :await ownerRequest<PassageAnnotation>(base,'POST',{start:editor.passage.start,end:editor.passage.end,quote:editor.passage.quote,bodyKey:editor.bodyKey,...fields});
        if(alive.current){
          setMarks(items=>[...items.filter(item=>item.id!==next.id),next]);setColor(next.color);
          const message=operation==='highlight'?(mark?'划线样式已保存':'划线已保存')
            :next.note?'选区笔记已保存':mark?.note.trim()?'笔记已清除，划线已保留':'划线已保存';
          setFeedback({text:message});
        }
      }
      if(alive.current){setPanel(null);clear();}
    }catch(err){
      if(alive.current&&!expired(err)){
        const conflict=err instanceof OwnerRequestError&&err.status===409;
        const error=conflict?'这条划线已在另一窗口变更，请重新载入核对。':'请求未确认，请重新载入核对已保存的内容。';
        const failed={...editor,error,review:true};
        setPanel(operation==='delete'?{kind:'delete',editor:failed,fromEditor:panel?.kind==='delete'&&panel.fromEditor}:{kind:'note',editor:failed});
      }
    }finally{working.current=false;if(alive.current)setBusy(false);}
  };
  const reload=async()=>{
    if(working.current)return;
    working.current=true;setBusy(true);
    try{
      const {items}=await read();if(!alive.current)return;
      setMarks(items);setLoadError(false);
      if(panel?.kind==='note'||panel?.kind==='delete'){
        const editor=panel.editor;
        const mark=items.find(m=>m.bodyKey===editor.bodyKey&&m.start===editor.passage.start&&m.end===editor.passage.end&&m.quote===editor.passage.quote);
        let nextPanel=panel;
        if(panel.kind==='delete'&&!mark){
          if(!panel.fromEditor||editor.draft===(editor.mark?.note??'')){setPanel(null);clear();return;}
          nextPanel={kind:'note',editor};
        }
        setPanel({...nextPanel,editor:{...editor,mark,review:false,error:undefined,
          color:mark&&editor.color===(editor.mark?.color??color)?mark.color:editor.color,
          draft:mark&&editor.draft===(editor.mark?.note??'')?mark.note:editor.draft,
          compare:mark?(mark.note||'尚无笔记'):'这段选文目前没有划线。'}});
      }
    }catch(err){if(alive.current&&!expired(err)){
      if(panel?.kind==='note'||panel?.kind==='delete')setPanel({...panel,editor:{...panel.editor,error:'暂时无法载入，请重试。'}});
      else setLoadError(true);
    }}finally{working.current=false;if(alive.current)setBusy(false);}
  };
  const saveColor=(chosen:AnnotationColor)=>{
    if(pick)void write({...editorFor(pick.passage,pick.mark),color:chosen},'highlight');
  };
  const openNote=(passage:Passage,mark?:PassageAnnotation)=>{if(owner)setPanel({kind:'note',editor:editorFor(passage,mark)});};
  const privatePanel=panel?.kind==='note'||panel?.kind==='delete'?panel:null;
  const edit=privatePanel?.editor;
  const dirty=panel?.kind==='discard'||(!!edit&&edit.draft!==(edit.mark?.note??''));
  useEffect(()=>{onDirtyChange(dirty);return ()=>onDirtyChange(false);},[dirty,onDirtyChange]);
  const disabled=busy||checking||loading;
  return <>
    {owner&&!checking&&actionHost&&createPortal(<button type="button" className="floating-tool-button" title="划线与笔记"
      aria-label={`本文划线与笔记（${visible.length}）`} aria-haspopup="dialog" onClick={()=>{clear();setPanel({kind:'list'});}}>
      <IconMessage size={20}/></button>,actionHost)}
    {owner&&!checking&&<div role="status" aria-live="polite" aria-atomic="true" className="passage-feedback">
      {feedback&&!panel&&<span>{feedback.text}</span>}</div>}
    {noteAnchors.map(({id,host})=>{
      const mark=visible.find(item=>item.id===id);
      return mark&&createPortal(<button type="button" className="passage-note-marker" data-color={mark.color}
        aria-label={'查看选区笔记：'+mark.quote.slice(0,32)} title="查看选区笔记" onClick={()=>openNote(mark,mark)}><IconMessage size={14}/></button>,host,id);
    })}
    {linkMessage&&<p className="passage-hint" role="status">{linkMessage}</p>}
    {showBar&&pick&&createPortal(<div ref={toolbar} role="group" aria-label="选中文字操作" className="passage-tools" data-reading-controls
      onMouseDown={event=>event.preventDefault()}
      onBlur={event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget as Node)&&!panel)clear();}}>
      {owner&&!checking&&!pick.mark&&<button type="button" disabled={disabled} onClick={()=>saveColor(color)}>划线</button>}
      {owner&&!checking&&<div className="passage-swatches">{annotationColors.map(c=>
        <button key={c} type="button" className="passage-swatch" data-color={c} title={colors[c]} aria-label={colors[c]}
          aria-pressed={pick.mark?.color===c} disabled={disabled} onClick={()=>saveColor(c)}><i/></button>)}</div>}
      {owner&&!checking&&<button type="button" disabled={disabled} onClick={()=>openNote(pick.passage,pick.mark)}><IconMessage size={15}/>笔记</button>}
      {owner&&!checking&&!disabled&&pick.passage.quote.trim().length>=2&&<>
        <Link to={'/admin/reader/research?article='+articleId} state={{research:'articles',selection:pick.passage.quote.slice(0,300)}}>相似段落</Link>
        <Link to={'/admin/reader/research?article='+articleId} state={{research:'notes',selection:pick.passage.quote.slice(0,300)}}>相关笔记</Link>
      </>}
      <button type="button" data-passage-share disabled={busy} onClick={()=>setPanel({kind:'share',passage:pick.passage})}><IconShare size={15}/>分享</button>
      {pick.mark&&owner&&!checking&&<button type="button" disabled={disabled} onClick={()=>setPanel({kind:'delete',editor:editorFor(pick.passage,pick.mark)})}>{deleteLabel(pick.mark)}</button>}
    </div>,document.body)}
    {panel?.kind==='list'&&owner&&!checking&&<PassageDialog title="本文划线与笔记" returnTo={body} onClose={close}>
      <div className="passage-panel">
        {loading?<p role="status">正在载入划线…</p>:loadError?<p role="alert">私人划线暂时无法载入。 <button type="button" className="passage-reload" disabled={busy} onClick={()=>void reload()}>重新载入</button></p>
          :visible.length?<PassageEntries marks={visible} bodyKey={bodyKey} actions={mark=><>
            <button type="button" onClick={()=>{
              if(locateMark(mark))setPanel(null);
              else setPanel({kind:'list',issue:mark.bodyKey===bodyKey?'这段文字目前无法定位，可展开正文中的代码块后重试。':'新版正文中未找到唯一可见的相同选段，已保留早前摘录。'});
            }}>{mark.bodyKey===bodyKey?'定位原文':'在新版中查找'}</button>
            <button type="button" onClick={()=>setPanel({kind:'note',editor:{...editorFor(mark,mark),fromList:true}})}>{mark.note.trim()?'编辑笔记':'添加笔记'}</button>
          </>}/>:<p>本文还没有划线。选中正文即可划线或写笔记。</p>}
        {panel.issue&&<p role="status">{panel.issue}</p>}
        <div className="passage-actions"><button type="button" onClick={()=>{close();onArticleNote();}}>打开整篇笔记</button>
          <Link to={noteReviewHref()}>笔记回顾</Link></div>
      </div>
    </PassageDialog>}
    {owner&&!checking&&loadError&&<p className="passage-hint">私人划线暂时无法载入。 <button type="button" disabled={busy} onClick={()=>void reload()}>重新载入</button></p>}
    {panel?.kind==='discard'&&owner&&!checking&&<PassageDialog title="放弃这段笔记的修改？" returnTo={body} onClose={close}>
      <div className="passage-panel"><p>这段笔记还有未保存的修改。</p><div className="passage-actions">
        <button type="button" data-initial-focus className="primary" onClick={close}>继续编辑</button>
        <button type="button" onClick={()=>{clear();setPanel(panel.editor.fromList?{kind:'list'}:null);}}>放弃修改</button>
      </div></div>
    </PassageDialog>}
    {panel?.kind==='share'&&<PassageDialog title="分享这段文字" returnTo={body} onClose={close}>
      <PassageShare quote={panel.passage.quote} title={title} credit={credit} url={passageUrl(bodyKey,panel.passage)}/>
    </PassageDialog>}
    {privatePanel&&edit&&owner&&!checking&&<PassageDialog key={privatePanel.kind} title={privatePanel.kind==='delete'?deleteLabel(edit.mark):'选区笔记'} returnTo={body} onClose={close}>
      <div className="passage-panel"><blockquote>{edit.passage.quote}</blockquote>
        {privatePanel.kind==='note'?<>
          <label className="passage-field">笔记内容<textarea data-initial-focus maxLength={annotationNoteLimit} value={edit.draft} disabled={busy}
            onChange={event=>setPanel({...privatePanel,editor:{...edit,draft:event.target.value}})}/></label>
          <div className="passage-note-meta">
            {edit.mark?.note.trim()&&edit.draft.trim()&&<button type="button" disabled={busy}
              onClick={()=>setPanel({...privatePanel,editor:{...edit,draft:''}})}>清空笔记</button>}
            <span className="passage-counter">{edit.draft.length} / {annotationNoteLimit}</span>
          </div></>
        :<p>{edit.mark?.note.trim()?'这段划线和附在上面的笔记将一起删除。':'删除这段文字上的划线？'}</p>}
        {edit.error&&<p role="alert">{edit.error} {edit.review&&<button type="button" className="passage-reload" disabled={busy} onClick={()=>void reload()}>重新载入</button>}</p>}
        {edit.compare!==undefined&&<div className="passage-compare"><h3>服务端已保存内容{edit.mark&&' · '+colors[edit.mark.color]}</h3><p>{edit.compare}</p></div>}
        <div className="passage-actions">
          {privatePanel.kind==='note'&&edit.mark&&<button type="button" className="passage-remove" disabled={busy} onClick={()=>setPanel({kind:'delete',editor:edit,fromEditor:true})}>{deleteLabel(edit.mark)}</button>}
          <button type="button" data-initial-focus={privatePanel.kind==='delete'?true:undefined} disabled={busy} onClick={close}>取消</button>
          <button type="button" className="primary" disabled={busy||edit.review} onClick={()=>void write(edit,privatePanel.kind)}>
            {privatePanel.kind==='delete'?'确认删除':edit.mark?.note.trim()&&!edit.draft.trim()?'清除笔记并保留划线':'保存笔记'}</button>
        </div>
      </div>
    </PassageDialog>}
  </>;
}
