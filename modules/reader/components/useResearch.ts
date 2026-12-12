import {useEffect,useRef,useState} from 'react';
import {useBlocker,useLocation,useNavigationType} from 'react-router';
import {ownerRequest,OwnerRequestError} from '../client.ts';
import type {ResearchHome,ResearchQuestion,ResearchResults,ResearchScope,ResearchWorkspace} from '../contracts.ts';

const base='/api/admin/reader/questions';
type Edit=Partial<Pick<ResearchQuestion,'memo'|'pins'|'tracking'>> & {read?:string[]};

export function useResearch(home:ResearchHome,article:string|null){
  const seed=home.recent.find(item=>item.articleId===article);
  const location=useLocation(),navigation=useNavigationType();
  const [input,setInput]=useState(seed?.title.slice(0,300)??''),[scope,setScope]=useState<ResearchScope>(seed?'articles':'all');
  const [tab,setTab]=useState<'results'|'pins'|'inbox'|'progress'>('results');
  const [opening,setOpening]=useState(false);
  const [questions,setQuestions]=useState(home.questions);
  const [workspace,setWorkspace]=useState<ResearchWorkspace|null>(null);
  const [draft,setDraft]=useState(''),[review,setReview]=useState(false);
  const [exclude,setExclude]=useState(seed?.articleId);
  const [result,setResult]=useState<(ResearchResults&{question:string;scope:ResearchScope})|null>(null);
  const [searching,setSearching]=useState(false),[pending,setPending]=useState(false);
  const [error,setError]=useState(''),[problem,setProblem]=useState(''),[notice,setNotice]=useState('');
  const [uncertain,setUncertain]=useState(false);
  const active=workspace?.question;
  const dirty=!!active&&active.memo!==draft;
  const search=useRef<AbortController|null>(null),writing=useRef<AbortController|null>(null);
  const blocker=useBlocker(dirty||pending);
  useEffect(()=>{
    if(blocker.state!=='blocked')return;
    if(!pending&&window.confirm('专题笔记尚未保存，放弃修改并离开？'))blocker.proceed();
    else blocker.reset();
  },[blocker,pending]);
  useEffect(()=>{
    if(!dirty&&!pending)return;
    const protect=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',protect);
    return ()=>window.removeEventListener('beforeunload',protect);
  },[dirty,pending]);
  useEffect(()=>()=>{search.current?.abort();writing.current?.abort();},[]);

  function clearSearch(){
    search.current?.abort();setResult(null);setSearching(false);setError('');setExclude(undefined);
  }
  const find=async(text=input,where=scope,excluded:string|null|undefined=exclude)=>{
    if(opening)return;
    const excludeArticle=excluded??undefined;
    const question=text.trim();
    setTab('results');
    if(question.length<2){setError('请输入至少两个字符。');return;}
    clearSearch();setSearching(true);setExclude(excludeArticle);
    const abort=search.current=new AbortController();
    try{
      const answer=await ownerRequest<ResearchResults>('/api/admin/reader/research','POST',{question,scope:where,excludeArticle},{signal:abort.signal});
      if(!abort.signal.aborted)setResult({...answer,question,scope:where});
    }catch(err){
      if(!abort.signal.aborted)setError(err instanceof OwnerRequestError?err.message:'未能检索书库，请稍后重试。');
    }finally{if(!abort.signal.aborted)setSearching(false);}
  };
  const similar=(title:string,id:string)=>{
    const text=title.replace(/\s+/g,' ').slice(0,300);
    setScope('articles');setInput(text);void find(text,'articles',id);
  };
  // Only an explicit jump from the owner's article tools starts local search.
  // Reloading a URL or opening a title from the library still just pre-fills the form.
  useEffect(()=>{
    const request=location.state as {research?:unknown;selection?:unknown}|null;
    if(!seed||navigation!=='PUSH'||(request?.research!=='articles'&&request?.research!=='notes'))return;
    const text=(typeof request.selection==='string'?request.selection:seed.title).replace(/\s+/g,' ').trim().slice(0,300);
    setScope(request.research);setInput(text);
    void find(text,request.research,request.research==='articles'?seed.articleId:null);
  },[location.key]);
  const canLeave=()=>!pending&&(!dirty||window.confirm('专题笔记尚未保存，放弃修改并切换？'));

  const change=async(action:'open'|'create'|'update'|'reload',id?:string,edit?:Edit)=>{
    if(writing.current)return;
    const reopening=action==='open'&&id===active?.id;
    if(!reopening&&(action==='open'||action==='create')&&!canLeave())return;
    setOpening(action==='open');
    setPending(true);setProblem('');setNotice('');
    const abort=writing.current=new AbortController();
    const creating=action==='create',saving=action==='update';
    try{
      const data=await ownerRequest<ResearchWorkspace>(id?base+'/'+id:base,creating?'POST':saving?'PATCH':'GET',
        creating?{question:input.trim()}:saving?{...edit,expectedVersion:active!.version}:undefined,{signal:abort.signal});
      if(abort.signal.aborted)return;
      const saved=data.question;
      setWorkspace(data);
      setQuestions(items=>[{id:saved.id,question:saved.question,tracking:saved.tracking,unread:saved.unread,pinCount:saved.pins.length},
        ...items.filter(item=>item.id!==saved.id)]);
      setUncertain(false);
      const keep=(action==='reload'||reopening)&&(dirty||uncertain)||saving&&edit?.memo===undefined;
      if(!keep)setDraft(saved.memo);
      setReview(keep&&draft!==saved.memo&&(action==='reload'||review||reopening&&active?.memo!==saved.memo));
      if(action==='open'){
        if(!reopening){clearSearch();setInput(saved.question);setScope('all');}
        setTab(saved.unread?'inbox':'pins');
      }
      if(creating)setTab(result||searching?'results':'pins');
      if(creating)setNotice('已保存问题。后续发现的相关段落将出现在“新线索”中。');
      else if(saving)setNotice(edit?.memo!==undefined?'专题笔记已保存。':edit?.pins?'专题材料已更新。':edit?.read?'已标记为已阅。':saved.tracking?'已恢复跟踪。':'已暂停跟踪。');
      else if(action==='reload')setNotice('已载入保存的版本。');
    }catch(err){
      if(abort.signal.aborted)return;
      if(saving)setUncertain(true);
      setProblem(err instanceof OwnerRequestError&&err.status<500?err.message:
        saving||creating?'未能确认保存结果，请重新载入核对。':'无法载入专题，请稍后重试。');
    }finally{
      if(!abort.signal.aborted){writing.current=null;setPending(false);setOpening(false);}
    }
  };
  const reloadList=async()=>{
    if(writing.current)return;
    const abort=writing.current=new AbortController();
    setPending(true);
    try{
      const data=await ownerRequest<{items:ResearchHome['questions']}>(base,'GET',undefined,{signal:abort.signal});
      if(!abort.signal.aborted){setQuestions(data.items);setProblem('');setNotice('专题列表已更新。');}
    }catch{if(!abort.signal.aborted)setProblem('未能更新专题列表，请重试。');}
    finally{if(!abort.signal.aborted){writing.current=null;setPending(false);}}
  };
  return {
    input,scope,setScope,editInput:(value:string)=>{setInput(value);setExclude(undefined);setError('');},
    find,similar,tab,setTab,result,error,searching,questions,workspace,draft,dirty,review,opening,exclude,
    editMemo:(text:string)=>{setDraft(text);setNotice('');},pending,notice,problem,uncertain,
    open:(id:string)=>change('open',id),create:()=>change('create'),reload:()=>active?change('reload',active.id):reloadList(),
    update:(edit:Edit)=>change('update',active!.id,edit),reloadList,
    close:()=>{
      if(!canLeave())return;
      setWorkspace(null);setTab('results');setDraft('');setReview(false);setNotice('');setProblem('');setUncertain(false);
    },
  };
}
