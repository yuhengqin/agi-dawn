import {lazy,Suspense,useEffect,useState} from "react";
import {Link,useOutletContext} from "react-router";
import {OwnerRequestError,ownerRequest} from "../client.ts";
import type {LibraryMatch,ReaderNote,ReaderState} from "../contracts.ts";
import {withLibrarySearch} from "../library-navigation.ts";
import {fullDateTime} from "../../../apps/web/app/lib/format.ts";
import {searchWords} from "@agidawn/contracts/search";

const NoteMarkdown=lazy(()=>import("./NoteMarkdown.tsx"));

function highlightedNote(text:string,returnSearch:string){
  const words=searchWords(new URLSearchParams(returnSearch).get("q")??"").sort((a,b)=>b.length-a.length);
  if(!words.length)return text;
  const escaped=words.map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
  return text.split(new RegExp("("+escaped.join("|")+")","gi")).map((part,i)=>i%2?<mark key={i}>{part}</mark>:part);
}

/** Inline expandable whole-article note view for the private library list. */
export default function LibraryNote({articleId,snippet,updatedAt,returnSearch,hit,articleState,remember}:{
  articleState:{libraryKey:string;libraryTrail:string[]};
  remember:(id:string)=>void;
  articleId:string;
  snippet:string;
  updatedAt:string;
  returnSearch:string;
  hit?:LibraryMatch;
}){
  const [open,setOpen]=useState(false),[attempt,setAttempt]=useState(0);
  const [note,setNote]=useState<ReaderNote|null>(null),[error,setError]=useState(false);
  const {expireSession}=useOutletContext<{expireSession:()=>void}>();

  useEffect(()=>{
    if(!open)return;
    const abort=new AbortController();
    setNote(null);setError(false);
    ownerRequest<{state:ReaderState;note:ReaderNote}>('/api/admin/reader/articles/'+articleId+'?view=personal','GET',undefined,{signal:abort.signal})
      .then(value=>{if(!abort.signal.aborted)setNote(value.note);})
      .catch(err=>{
        if(abort.signal.aborted)return;
        if(err instanceof OwnerRequestError&&err.status===401)expireSession();
        else setError(true);
      });
    return ()=>abort.abort();
  },[articleId,open,attempt,expireSession]);

  return <div className="mt-1 flex flex-wrap items-center gap-x-4 text-sm leading-relaxed">
    {!open&&<p className="w-full break-words"><span className="font-medium">{hit?'文章笔记（命中关键词）':'文章笔记'}：</span>{hit?highlightedNote(hit.snippet,returnSearch):snippet}</p>}
    <p className="mt-1 text-ink-3">笔记保存：<time dateTime={updatedAt}>{fullDateTime(updatedAt)}</time></p>
    <details className="mt-1 open:w-full" onToggle={event=>{const shown=event.currentTarget.open;setOpen(shown);if(!shown)setNote(null);}}>
      <summary className="w-fit cursor-pointer py-1 text-sm font-medium text-accent">展开文章笔记</summary>
      {open&&(error?<p role="alert" className="mt-2 text-hot">文章笔记载入失败。 <button type="button" className="text-accent underline" onClick={()=>setAttempt(n=>n+1)}>重试</button></p>
        :!note?<p role="status" className="mt-2 text-ink-3">正在载入笔记…</p>
        :note.text.trim()?<Suspense fallback={<p className="mt-2 text-ink-3">正在加载排版…</p>}><NoteMarkdown className="mt-2" text={note.text} articleHref={"/items/"+articleId}/></Suspense>
        :<p className="mt-2 text-ink-3">这篇笔记已清空。</p>)}
    </details>
    <Link state={articleState} onClick={()=>remember(articleId)} className="mt-1 inline-block text-sm text-accent underline" to={withLibrarySearch("/admin/reader/articles/"+articleId,returnSearch)+"#note-editor"}>编辑笔记</Link>
  </div>;
}
