import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Link} from 'react-router';
import type {ArticlePassages} from '@agidawn/web/modules';
import {IconMessage,IconShare} from '../../../apps/web/app/components/icons.tsx';
import {ownerRequest,OwnerRequestError} from '../client.ts';
import {annotationColors,annotationNoteLimit,annotationQuoteLimit,type AnnotationColor,type ArticleAnnotations,type Passage,type PassageAnnotation} from '../contracts.ts';
import type {NoteSession} from './article-note.ts';
import {samePassage,validTarget} from './note-drafts.ts';
import {colors,deleteLabel,writeMark,type Selection} from './passage-note.ts';
import PassageNote from './PassageNote.tsx';
import PassageDialog from './PassageDialog.tsx';
import PassageShare from './PassageShare.tsx';
import PassageEntries from './PassageEntries.tsx';
import {noteReviewHref} from '../library-navigation.ts';
import {passageUrl} from './passage-text.ts';
import {usePassageSelection,usePassageToolbar} from './usePassageSelection.ts';
import './passages.css';

const empty:PassageAnnotation[]=[];
type Panel={kind:'note';selection:Selection}|{kind:'list';issue?:string}|{kind:'share';passage:Passage};
type Props=ArticlePassages&{
  articleId:string;base:string;session?:NoteSession;checking:boolean;
  onDirtyChange:(dirty:boolean)=>void;onRecoveryChange:(pending:boolean)=>void;onArticleNote:()=>void;
};
const expired=(err:unknown)=>err instanceof OwnerRequestError&&err.status===401;

export default function PassageTools({articleId,body,actionHost,bodyKey,title,credit,base,session,checking,onDirtyChange,onRecoveryChange,onArticleNote}:Props){
  const owner=!!session;
  const [marks,setMarks]=useState<PassageAnnotation[]>(empty),[loading,setLoading]=useState(owner),[loadError,setLoadError]=useState('');
  const [panel,setPanel]=useState<Panel|null>(null),[busy,setBusy]=useState(false);
  const [color,setColor]=useState<AnnotationColor>('yellow');
  const [feedback,setFeedback]=useState<{text:string}|null>(null);
  const alive=useRef(true),working=useRef(false);
  const visible=owner&&!checking?marks:empty;
  const {pick,clear,resume,toolbar,linkMessage,noteAnchors,locateMark}=usePassageSelection(body,bodyKey,visible,!!panel||busy);
  const showBar=!!pick&&!panel;
  usePassageToolbar(toolbar,pick,showBar);
  const forgetSynced=(items:PassageAnnotation[])=>{
    for(const draft of session?.storage?.passages??[]){
      if(items.some(item=>samePassage(item,draft.target)&&item.note===draft.text))draft.remove();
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
  const close=()=>{
    if(working.current)return;
    if(panel?.kind==='share'){setPanel(null);resume();return;}
    if(panel?.kind==='note'&&panel.selection.fromList){setPanel({kind:'list'});return;}
    setPanel(null);clear();
  };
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
  const saveColor=async(chosen:AnnotationColor)=>{
    if(!session||!pick||working.current||!valid(pick.passage))return;
    working.current=true;setBusy(true);setFeedback(null);
    const {mark,passage}=pick;
    try{
      const next=await writeMark(base,session.csrf,{...passage,bodyKey,color:chosen},mark,mark?.note??'');
      if(!alive.current||session.signal.aborted)return;
      saved(next);clear();
      setFeedback({text:mark?'划线样式已保存':'划线已保存'});
    }catch(err){
      if(!alive.current||expired(err))return;
      clear();setLoadError('划线保存结果未确认，请重新载入核对。');
      setPanel({kind:'list'});
    }finally{working.current=false;if(alive.current)setBusy(false);}
  };
  const openNote=({start,end,quote}:Passage,mark?:PassageAnnotation,fromList=false,deleting=false)=>{
    if(!owner||busy||loadError||!valid({start,end,quote}))return;
    const target={start,end,quote,bodyKey:mark?.bodyKey??bodyKey,color:mark?.color??color};
    const draft=drafts.find(item=>samePassage(item.target,target));
    setFeedback(null);
    setPanel({kind:'note',selection:{target:mark?target:draft?.target??target,mark,fromList,deleting}});
  };
  const disabled=busy||checking||loading||!!loadError;
  return <>
    {owner&&!checking&&actionHost&&createPortal(<button type="button" className="floating-tool-button" disabled={busy} title={pending?'划线与笔记（有草稿）':'划线与笔记'} data-note-alert={pending||undefined}
      aria-label={`本文划线与笔记（${visible.length}）${pending?'，有草稿':''}`} aria-haspopup="dialog" onClick={()=>{clear();setPanel({kind:'list'});}}>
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
      {pick.mark&&owner&&!checking&&<button type="button" disabled={disabled} onClick={()=>openNote(pick.passage,pick.mark,false,true)}>{deleteLabel(pick.mark)}</button>}
    </div>,document.body)}
    {panel?.kind==='list'&&owner&&!checking&&<PassageDialog title="本文划线与笔记" returnTo={body} onClose={close}>
      <div className="passage-panel">
        {!loading&&!loadError&&drafts.length>0&&<section>
          <h3>本机未同步的选区笔记</h3>
          <ul className="passage-entries">{drafts.filter((draft,index)=>drafts.findIndex(item=>samePassage(item.target,draft.target))===index)
            .map(({target})=><li key={target.bodyKey+':'+target.start+':'+target.end}>
              <blockquote>{target.quote}</blockquote>
              <div className="passage-entry-actions">{target.bodyKey!==bodyKey&&<span>早前版本</span>}
                <button type="button" onClick={()=>openNote(target,marks.find(item=>samePassage(item,target)),true)}>查看草稿</button>
              </div>
            </li>)}</ul>
        </section>}
        {loading?<p role="status">正在载入划线…</p>:loadError?<p role="alert">{loadError} <button type="button" className="passage-reload" disabled={busy} onClick={()=>void reload()}>重新载入</button></p>
          :visible.length?<PassageEntries marks={visible} bodyKey={bodyKey} actions={mark=><>
            <button type="button" onClick={()=>{
              if(locateMark(mark))setPanel(null);
              else setPanel({kind:'list',issue:mark.bodyKey===bodyKey?'这段文字目前无法定位，可展开正文中的代码块后重试。':'新版正文中未找到唯一可见的相同选段，已保留早前摘录。'});
            }}>{mark.bodyKey===bodyKey?'定位原文':'在新版中查找'}</button>
            <button type="button" onClick={()=>openNote(mark,mark,true)}>{mark.note.trim()?'编辑笔记':'添加笔记'}</button>
          </>}/>:<p>本文还没有划线。选中正文即可划线或写笔记。</p>}
        {panel.issue&&<p role="status">{panel.issue}</p>}
        <div className="passage-actions"><button type="button" onClick={()=>{close();onArticleNote();}}>打开整篇笔记</button>
          <Link to={noteReviewHref()}>笔记回顾</Link></div>
      </div>
    </PassageDialog>}
    {owner&&!checking&&!panel&&loadError&&<p className="passage-hint">{loadError} <button type="button" disabled={busy} onClick={()=>void reload()}>重新载入</button></p>}
    {panel?.kind==='share'&&<PassageDialog title="分享这段文字" returnTo={body} onClose={close}>
      <PassageShare quote={panel.passage.quote} title={title} credit={credit} url={passageUrl(bodyKey,panel.passage)}/>
    </PassageDialog>}
    {panel?.kind==='note'&&session&&<PassageNote base={base} session={session} selection={panel.selection} body={body}
      checking={checking} reload={read} onSaved={saved} onDirtyChange={onDirtyChange} onClose={close}
      onDeleted={mark=>{
        setMarks(items=>items.filter(item=>item.id!==mark.id));
        setFeedback({text:mark.note.trim()?'划线及笔记已删除':'划线已删除'});
        close();
      }}/>}
  </>;
}
