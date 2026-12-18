import {dismissToast,toast,type ToastResult} from "../../../apps/web/app/components/ui/Toast.tsx";
import {IconFolderMinus} from "../../../apps/web/app/components/icons.tsx";
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {useBlocker,useLocation,useNavigationType,useOutletContext} from 'react-router';
import {ownerRequest,OwnerRequestError} from '../client.ts';
import {refKey} from '../research-links.ts';
import type {ResearchHome,ResearchQuestion,ResearchResults,ResearchScope,ResearchWorkspace} from '../contracts.ts';

const base='/api/admin/reader/questions';
type Edit=Partial<Pick<ResearchQuestion,'memo'|'pins'|'tracking'>> & {read?:string[]};

type Tab='results'|'pins'|'inbox'|'progress';
type Search={question:string;scope:ResearchScope;excludeArticle?:string};
type ResearchVisit={
  article:string|null;input:string;scope:ResearchScope;exclude?:string;topicId?:string;tab:Tab;
  sort:'rank'|'date';submitted?:Search;
};

export function useResearch(home:ResearchHome,article:string|null){
  const seed=home.recent.find(item=>item.articleId===article);
  const location=useLocation(),navigation=useNavigationType();
  const {sessionViews}=useOutletContext<{sessionViews:Map<string,unknown>}>();
  const [prior]=useState(()=>{
    const saved=sessionViews.get("reader.research") as ResearchVisit|undefined;
    return saved && (saved.article===article || !article) && !(navigation==='PUSH'&&article) ? saved : undefined;
  });
  const [input,setInput]=useState(prior?.input??seed?.title.slice(0,300)??''),[scope,setScope]=useState<ResearchScope>(prior?.scope??(seed?'articles':'all'));
  const [sort,setSort]=useState<'rank'|'date'>(prior?.sort??'rank');
  const [tab,setTab]=useState<Tab>('results');
  const [opening,setOpening]=useState(false);
  const [questions,setQuestions]=useState(home.questions);
  const [workspace,setWorkspace]=useState<ResearchWorkspace|null>(null);
  const [draft,setDraft]=useState(''),[review,setReview]=useState(false);
  const [exclude,setExclude]=useState(prior?prior.exclude:seed?.articleId);
  const [result,setResult]=useState<(ResearchResults&Search)|null>(null);
  const [searching,setSearching]=useState(false),[pending,setPending]=useState(false);
  const [error,setError]=useState(''),[problem,setProblem]=useState(''),[notice,setNotice]=useState('');
  const [listStatus,setListStatus]=useState("");
  const [listError,setListError]=useState("");
  const [uncertain,setUncertain]=useState(false);
  const active=workspace?.question;
  const dirty=!!active&&active.memo!==draft;
  const tabs=useRef(new Map<string,Tab>());
  useLayoutEffect(()=>{
    if(active)tabs.current.set(active.id,tab);
    const visit:ResearchVisit={article,input,scope,exclude,sort,topicId:active?.id,tab,
      submitted:result?{question:result.question,scope:result.scope,excludeArticle:result.excludeArticle}:undefined};
    sessionViews.set("reader.research",visit);
  },[article,input,scope,exclude,sort,active?.id,tab,result,sessionViews]);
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
      if(!abort.signal.aborted)setResult({...answer,question,scope:where,excludeArticle});
    }catch(err){
      if(!abort.signal.aborted)setError(err instanceof OwnerRequestError?err.message:'未能检索书库，请稍后重试。');
    }finally{if(!abort.signal.aborted)setSearching(false);}
  };
  const similar=(title:string,id:string)=>{
    const text=title.replace(/\s+/g,' ').slice(0,300);
    setScope('articles');setInput(text);void find(text,'articles',id);
  };
  // Article links without an explicit search request only prefill the form.
  useEffect(()=>{
    const request=location.state as {research?:unknown;selection?:unknown}|null;
    if(!seed||navigation!=='PUSH'||(request?.research!=='articles'&&request?.research!=='notes'))return;
    const text=(typeof request.selection==='string'?request.selection:seed.title).replace(/\s+/g,' ').trim().slice(0,300);
    setScope(request.research);setInput(text);
    void find(text,request.research,request.research==='articles'?seed.articleId:null);
  },[location.key]);
  const canLeave=()=>!pending&&(!dirty||window.confirm('专题笔记尚未保存，放弃修改并切换？'));

  // Undo only the removed reference against the latest open question and its version.
  const restorePin=useRef<(id:string,pin:ResearchQuestion['pins'][number],index:number,check:boolean)=>Promise<ToastResult>>(null);
  function pinAction(id:string,pin:ResearchQuestion['pins'][number],index:number,step:'undo'|'check'|'restore'){
    const label={undo:'撤销',check:'核对专题',restore:'恢复摘录'}[step];
    const pending=step==='check'?'正在核对专题…':'正在恢复摘录…';
    return {label,pending,failure:'专题暂时无法更新，请稍后重试。',run:async()=>{
      const handle=restorePin.current;
      if(!handle)throw new Error("专题已关闭");
      return handle(id,pin,index,step==='check');
    }};
  }
  useLayoutEffect(()=>()=>dismissToast("research-undo"),[active?.id]);
  const change=async(action:'open'|'create'|'update'|'reload',id?:string,edit?:Edit,restoreTab?:Tab,undo=false):Promise<boolean>=>{
    if(writing.current)return false;
    const reopening=action==='open'&&id===active?.id;
    if(!reopening&&(action==='open'||action==='create')&&!canLeave())return false;
    setOpening(action==='open');
    setPending(true);setProblem('');setNotice('');
    const abort=writing.current=new AbortController();
    const creating=action==='create',saving=action==='update';
    try{
      const data=await ownerRequest<ResearchWorkspace>(id?base+'/'+id:base,creating?'POST':saving?'PATCH':'GET',
        creating?{question:input.trim()}:saving?{...edit,expectedVersion:active!.version}:undefined,{signal:abort.signal});
      if(abort.signal.aborted)return false;
      const saved=data.question;
      if(saving&&(saved.id!==id||saved.version!==active!.version+1||
        edit?.pins&&saved.pins.map(refKey).join(",")!==edit.pins.map(refKey).join(",")))throw new Error("专题保存结果未确认");
      setWorkspace(data);
      setQuestions(items=>[{id:saved.id,question:saved.question,tracking:saved.tracking,unread:saved.unread,pinCount:saved.pins.length},
        ...items.filter(item=>item.id!==saved.id)]);
      setUncertain(false);
      const keep=(action==='reload'||reopening)&&(dirty||uncertain)||saving&&edit?.memo===undefined;
      if(!keep)setDraft(saved.memo);
      setReview(keep&&draft!==saved.memo&&(action==='reload'||review||reopening&&active?.memo!==saved.memo));
      if(action==='open'){
        if(!reopening&&!input.trim()&&!result&&!searching&&!restoreTab){setInput(saved.question);setScope('all');setExclude(undefined);}
        setTab(restoreTab??(!reopening?tabs.current.get(saved.id):undefined)??(saved.unread?'inbox':'pins'));
      }
      if(creating)setTab(result||searching?'results':'pins');
      if(creating)toast('问题已保存');
      else if(saving){
        if(edit?.memo!==undefined)toast('专题笔记已保存');
        else if(edit?.pins&&!undo){
          const index=active!.pins.findIndex(pin=>!saved.pins.some(next=>refKey(next)===refKey(pin)));
          if(index>=0){
            const pin=active!.pins[index]!;
            toast('已移出专题','ok',{key:'research-undo',icon:IconFolderMinus,action:pinAction(saved.id,pin,index,'undo')});
          }else setNotice('已收录到专题，共 '+saved.pins.length+' 段材料。');
        }
        else if(undo)return true;
        else if(edit?.read)toast(`已标记 ${edit.read.length} 条线索为已阅`);
        else setNotice(saved.tracking?'已恢复跟踪。':'已暂停跟踪。');
      }
      else if(action==='reload')setNotice('已载入保存的版本。');
      return true;
    }catch(err){
      if(abort.signal.aborted)return false;
      if(saving)setUncertain(true);
      setProblem(err instanceof OwnerRequestError&&err.status<500?err.message:
        saving||creating?'未能确认保存结果，请重新载入核对。':'无法载入专题，请稍后重试。');
      return false;
    }finally{
      if(!abort.signal.aborted){writing.current=null;setPending(false);setOpening(false);}
    }
  };
  useLayoutEffect(()=>{
    restorePin.current=async(id,pin,index,check)=>{
      if(!active||active.id!==id||writing.current)throw new Error("专题暂不可用");
      if(!uncertain&&active.pins.some(item=>refKey(item)===refKey(pin)))return {text:'摘录已在专题中'};
      if(check){
        if(uncertain&&!await change('reload',id))throw new Error("核对失败");
        return {text:'已载入最新专题，请核对后恢复。',tone:'info',action:pinAction(id,pin,index,'restore')};
      }
      const pins=active.pins.slice();
      pins.splice(index,0,pin);
      if(!uncertain&&await change('update',id,{pins},undefined,true))return {text:'摘录已恢复'};
      return {text:'摘录恢复结果未确认，请先核对。',tone:'warning',action:pinAction(id,pin,index,'check')};
    };
    return ()=>{restorePin.current=null;};
  });
  // Re-read private evidence and topic versions on return. Never retain results or unsaved memos.
  useEffect(()=>{
    if (!prior) return;
    if (prior.submitted) {
      void find(prior.submitted.question,prior.submitted.scope,prior.submitted.excludeArticle??null);
      setExclude(prior.exclude);
    }
    if (prior.topicId) void change('open',prior.topicId,undefined,prior.tab);
  },[]);
  const reloadList=async()=>{
    if(writing.current)return;
    const abort=writing.current=new AbortController();
    setPending(true);setListError('');setListStatus('正在更新专题列表…');
    try{
      const data=await ownerRequest<{items:ResearchHome['questions']}>(base,'GET',undefined,{signal:abort.signal});
      if(!abort.signal.aborted){setQuestions(data.items);setListStatus('专题列表已更新，共 '+data.items.length+' 个问题。');}
    }catch{if(!abort.signal.aborted){setListStatus('');setListError('未能更新专题列表，请重试。');}}
    finally{if(!abort.signal.aborted){writing.current=null;setPending(false);}}
  };
  return {
    input,scope,setScope,sort,setSort,listError,listStatus,
    searchTopic:()=>{if(active){setInput(active.question);setScope("all");void find(active.question,'all',null);}},
    editInput:(value:string)=>{setInput(value);setExclude(undefined);setError('');},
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
