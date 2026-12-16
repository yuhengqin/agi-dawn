import {useEffect,useState} from "react";
import {useLocation,useNavigate} from "react-router";
import {ReasonDialog} from "../../../apps/web/app/features/admin/ui.tsx";
import {OwnerRequestError,ownerRequest} from "../client.ts";
import type {DeletionPreview} from "../contracts.ts";

export default function DeleteArticle({articleId,unsaved,busy}:{articleId:string;unsaved:boolean;busy:boolean}) {
  const [open,setOpen]=useState(false),[saving,setSaving]=useState(false);
  const [preview,setPreview]=useState<DeletionPreview|null>(null),[error,setError]=useState("");
  const [attempt,setAttempt]=useState(0);
  const navigate=useNavigate(),location=useLocation();
  const base="/api/admin/reader/articles/"+encodeURIComponent(articleId);
  useEffect(()=>{
    if(!open||unsaved)return;
    const abort=new AbortController();
    ownerRequest<DeletionPreview>(base+"/deletion","GET",undefined,{signal:abort.signal})
      .then(data=>{if(!abort.signal.aborted)setPreview(data);})
      .catch(()=>{if(!abort.signal.aborted)setError("无法核对这篇文章的记录，请重试。");});
    return ()=>abort.abort();
  },[open,unsaved,base,attempt]);

  async function remove() {
    if(!preview||saving||busy||unsaved)return false;
    setSaving(true);
    try {
      const {deletedAt}=await ownerRequest<{deletedAt:string}>(base,"DELETE",{version:preview.version});
      const list=(location.state as {returnToList?:{to?:string}}|null)?.returnToList?.to;
      await navigate("/admin/reader/trash",{replace:true,state:{articleId,deletedAt,list}});
      return true;
    } catch(error) {
      setSaving(false);
      setPreview(null);
      setError(error instanceof OwnerRequestError&&error.status===409?error.message:
        "暂时无法确认删除结果，请查看回收站或重新核对。");
      return false;
    }
  }
  const records=preview?[
    preview.hasNote&&"整篇笔记",preview.annotations>0&&preview.annotations+" 处划线",
    preview.selectionNotes>0&&preview.selectionNotes+" 条选区笔记",
    preview.starred&&"收藏",preview.pins>0&&preview.pins+" 条专题摘录",
  ].filter(Boolean).join("、"):"";
  return <>
    <button type="button" aria-haspopup="dialog" disabled={busy}
      className="ml-auto inline-flex min-h-7 items-center rounded-control px-2 text-[13px] text-ink-3 hover:bg-bg-sunk hover:text-hot focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
      onClick={event=>{
        event.currentTarget.focus({preventScroll:true});
        setPreview(null);setError("");setOpen(true);
      }}>删除文章</button>
    <ReasonDialog open={open} onClose={()=>setOpen(false)} onSubmit={remove} busy={saving}
      title="将这篇文章移入回收站？" showReason={false} requireReason={false} danger
      className="max-h-[85dvh] overflow-y-auto [&_button[type=submit]]:text-accent-contrast"
      confirmLabel="确认删除" confirmDisabled={!preview||unsaved||busy}
      description={unsaved?"当前有未保存的修改。请先保存或放弃修改，再删除文章。":
        "文章会立即从站内和私人书库中移除。7 天内可在后台「文章回收站」恢复，逾期将永久删除原文、译文和历史归档。"}>
      {!unsaved&&(preview?<div aria-live="polite" className="space-y-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
        <div><p className="font-medium text-ink">{preview.title}</p><p className="text-ink-3">{preview.source}</p></div>
        {records&&<div role="alert" className="rounded-control border border-amber/40 bg-amber/10 px-3 py-2 text-amber-ink">
          <p className="font-semibold">这篇文章有私人记录</p>
          <p>{records}。7 天后这些记录也会永久删除。{preview.pins>0&&"独立的专题笔记会保留。"}</p>
        </div>}
      </div>:error?<div className="text-sm">
        <p role="alert" className="text-hot">{error}</p>
        <button type="button" className="mr-5 min-h-9 text-accent underline" onClick={()=>{setError("");setAttempt(value=>value+1);}}>重新核对</button>
        <a className="text-accent underline" href="/admin/reader/trash">查看回收站</a>
      </div>:<p role="status" className="text-sm text-ink-3">正在核对私人记录…</p>)}
    </ReasonDialog>
  </>;
}
