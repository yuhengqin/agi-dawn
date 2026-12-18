import {toast} from "../../../apps/web/app/components/ui/Toast.tsx";
import {IconTrash} from "../../../apps/web/app/components/icons.tsx";
import {useEffect,useState} from "react";
import {useNavigate,useRevalidator} from "react-router";
import {ReasonDialog} from "../../../apps/web/app/features/admin/ui.tsx";
import {OwnerRequestError,ownerRequest} from "../client.ts";
import type {DeletionPreview} from "../contracts.ts";

export default function DeleteArticle({articleId,articleListUrl,unsaved,busy}:{articleId:string;articleListUrl:string;unsaved:boolean;busy:boolean}) {
  const [open,setOpen]=useState(false),[saving,setSaving]=useState(false);
  const [preview,setPreview]=useState<DeletionPreview|null>(null),[error,setError]=useState("");
  const [attempt,setAttempt]=useState(0);
  const navigate=useNavigate(),{revalidate}=useRevalidator();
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
      if(!deletedAt||!Number.isFinite(Date.parse(deletedAt)))throw new Error("删除时间未确认");
      toast("文章已移入回收站，7 天内可恢复","ok",{key:"trash-"+articleId,icon:IconTrash,action:{
        label:"撤销",pending:"正在恢复文章…",failure:"暂时无法确认恢复结果，请查看回收站或重试。",run:async signal=>{
          try{
            const result=await ownerRequest<{id:string;visible:boolean}>(base+"/restore","POST",{deletedAt},{signal});
            if(result.id!==articleId||typeof result.visible!=="boolean")throw new Error("恢复结果未确认");
            if(!signal.aborted)await revalidate();
            return {text:result.visible?"文章已恢复":"文章已恢复，仍未公开",
              link:{label:"查看文章",to:(result.visible?"/items/":"/admin/reader/articles/")+encodeURIComponent(articleId)}};
          }catch(error){
            if(error instanceof OwnerRequestError&&[404,409].includes(error.status)){
              if(!signal.aborted)await revalidate();
              return {text:"文章状态已变化，请核对回收站。",tone:"warning",link:{label:"查看回收站",to:"/admin/reader/trash"}};
            }
            throw error;
          }
        },
      }});
      await navigate(articleListUrl,{replace:true});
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
    preview.hasNote&&"1 份文章笔记",preview.annotations>0&&preview.annotations+" 处划线",
    preview.selectionNotes>0&&preview.selectionNotes+" 条选区笔记",
    preview.pins>0&&preview.pins+" 条专题摘录",preview.starred&&"已收藏",
  ].filter(Boolean).join(" · "):"";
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
      confirmLabel={records?"仍要删除":"移入回收站"} confirmDisabled={!preview||unsaved||busy}
      description={unsaved?"当前有未保存的修改。请先保存或放弃修改，再删除文章。":<>
        {records&&<div role="alert" className="my-3 rounded-control border border-amber/40 bg-amber/10 px-3 py-2 text-sm leading-relaxed text-amber-ink">
          <p className="font-semibold">你在这篇文章中保存了私人记录</p>
          <p>{records}</p>
        </div>}
        <p>文章将从站内和私人书库移除，7 天内可在后台「文章回收站」恢复。</p>
        <p>到期后，原文、译文、历史归档{records&&"及上述记录"}将永久删除。{preview&&preview.pins>0&&"独立的专题笔记会保留。"}</p>
      </>}>
      {!unsaved&&!preview&&(error?<div className="text-sm">
        <p role="alert" className="text-hot">{error}</p>
        <button type="button" className="mr-5 min-h-9 text-accent underline" onClick={()=>{setError("");setAttempt(value=>value+1);}}>重新核对</button>
        <a className="text-accent underline" href="/admin/reader/trash">查看回收站</a>
      </div>:<p role="status" className="text-sm text-ink-3">正在核对私人记录…</p>)}
    </ReasonDialog>
  </>;
}
