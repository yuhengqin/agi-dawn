import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import type {ArticleEngagement,ReaderItemSummary} from '@agidawn/contracts/site';
import {IconEye,IconHeart} from '../../components/icons';

type State={items:Record<string,ArticleEngagement>;ready:boolean;desired:ReadonlyMap<string,boolean>;toggle:(id:string)=>void};
const EngagementContext=createContext<State|null>(null);
// A new route reads these articles after the previous screen's accepted writes finish.
const savingLikes=new Map<string,Promise<void>>();
async function request<T>(url:string,init:RequestInit={}):Promise<T>{
  const response=await fetch(url,{...init,credentials:'same-origin'});
  if(!response.ok)throw new Error('engagement unavailable');return response.json() as Promise<T>;
}
export function EngagementProvider({items,trackView,children}:{items:ReaderItemSummary[];trackView?:string;children:ReactNode}){
  const [values,setValues]=useState<Record<string,ArticleEngagement>>({}),[ready,setReady]=useState(false),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  const [desired,setDesired]=useState<ReadonlyMap<string,boolean>>(new Map());
  const requests=useRef(new Map<string,{liked:boolean}>());
  const [retryable,setRetryable]=useState(true);
  const ids=items.map(i=>i.id).join(',');
  useEffect(()=>{
    if(!ids)return;
    if(!navigator.locks){setRetryable(false);setError('当前浏览器无法使用匿名点赞。');return;}
    const controller=new AbortController();let sent=false;
    setReady(false);setError('');setRetryable(true);setDesired(new Map());
    // A slow view response must not replace a like submitted while it was in flight.
    const update=(item:ArticleEngagement)=>{if(!controller.signal.aborted)setValues(previous=>({...previous,[item.id]:{...previous[item.id]!,views:Math.max(previous[item.id]?.views??0,item.views)}}));};
    const view=()=>{
      if(!trackView||sent||document.visibilityState!=='visible'||controller.signal.aborted)return;
      sent=true;
      void request<ArticleEngagement>(`/api/site/items/${trackView}/view`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:controller.signal}).then(update).catch(()=>{if(!controller.signal.aborted)setError('阅读数暂未更新。');});
    };
    // The first response sets a shared Cookie; serialize initialization across tabs.
    const writes=ids.split(',').flatMap(id=>savingLikes.get(id)??[]);
    void Promise.all(writes).then(()=>navigator.locks.request('reader-visitor',{signal:controller.signal},()=>request<{items:ArticleEngagement[]}>(`/api/site/engagement?${new URLSearchParams({ids})}`,{signal:controller.signal}))).then(result=>{
      if(controller.signal.aborted)return;
      setValues(Object.fromEntries(result.items.map(i=>[i.id,i])));setReady(true);
      document.addEventListener('visibilitychange',view);view();
    }).catch(()=>{if(!controller.signal.aborted)setError('互动数据暂时无法加载。');});
    return()=>{controller.abort();requests.current.clear();document.removeEventListener('visibilitychange',view);};
  },[ids,trackView,attempt]);
  async function toggle(id:string){
    const current=values[id];if(!ready||!current)return;
    const pending=requests.current.get(id);
    const intent=pending??{liked:current.liked};
    intent.liked=!intent.liked;
    setDesired(previous=>new Map(previous).set(id,intent.liked));
    if(pending)return;
    requests.current.set(id,intent);
    let confirmed=current;
    const active=()=>requests.current.get(id)===intent;
    const accept=(item:ArticleEngagement)=>setValues(previous=>({...previous,[id]:{...item,views:Math.max(previous[id]?.views??0,item.views)}}));
    const save=async()=>{try{
      setError('');
      while(confirmed.liked!==intent.liked){
        const wanted=intent.liked;
        confirmed=await request<ArticleEngagement>(`/api/site/items/${id}/like`,{method:wanted?'PUT':'DELETE',headers:{'Content-Type':'application/json'},body:'{}'});
        if(confirmed.liked!==wanted)throw new Error('Unconfirmed like');
        if(active())accept(confirmed);
      }
    }catch{
      if(!active())return;
      try{
        const result=await request<{items:ArticleEngagement[]}>(`/api/site/engagement?${new URLSearchParams({ids:id})}`);
        if(!active())return;
        const saved=result.items.find(item=>item.id===id);if(!saved)throw new Error();
        accept(saved);
        if(saved.liked!==intent.liked){setRetryable(false);setError(intent.liked?'点赞未能保存，可以再点一次。':'取消点赞未能保存，可以再点一次。');}
      }catch{if(active()){setReady(false);setRetryable(true);setError('暂时无法核对点赞状态。');}}
    }finally{
      if(active()){requests.current.delete(id);setDesired(previous=>{const next=new Map(previous);next.delete(id);return next;});}
    }};
    const saving=save();savingLikes.set(id,saving);
    try{await saving;}finally{if(savingLikes.get(id)===saving)savingLikes.delete(id);}
  }
  return <EngagementContext.Provider value={{items:values,ready,desired,toggle}}>
    {error&&<p role="status" className="my-2 text-sm text-ink-3">{error}{retryable&&<button type="button" className="ml-2 min-h-11 underline" onClick={()=>setAttempt(n=>n+1)}>重试</button>}</p>}
    {children}
  </EngagementContext.Provider>;
}
export function ArticleEngagementBar({item,compact=false,labelPrefix='',showViews=true}:{item:ReaderItemSummary;compact?:boolean;labelPrefix?:string;showViews?:boolean}){
  const state=useContext(EngagementContext),current=state?.items[item.id],counts=current??item.engagement;
  const liked=state?.desired.get(item.id)??current?.liked??false;
  const likes=Math.max(0,counts.likes+Number(liked)-Number(current?.liked??false));
  return <div className={`flex flex-wrap items-center gap-x-4 text-ink-3 tabular-nums ${compact?'text-xs':'text-[13px]'}`}>
    {showViews&&counts.views>0&&<span className="reader-meta-item" title="本站详情打开次数，同一浏览器30分钟内去重"><IconEye size={15}/><span><span className="sr-only">阅读 </span>{counts.views.toLocaleString('zh-CN')}</span></span>}
    <button type="button" aria-label={labelPrefix+(liked?'取消点赞':'点赞')} aria-pressed={liked} disabled={!state?.ready||!current} onClick={()=>state?.toggle(item.id)}
      className={`inline-flex items-center gap-1.5 hover:text-accent aria-pressed:text-accent disabled:cursor-wait focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${compact?'min-h-9 min-w-9 justify-center rounded-mark px-2 hover:bg-accent/10 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11':'min-h-11'}`} title="同一浏览器可点赞一次，再点取消">
      <IconHeart size={15} fill={liked?'currentColor':'none'}/>{likes>0&&<span>{likes.toLocaleString('zh-CN')}</span>}
    </button>
  </div>;
}
