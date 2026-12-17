import {toast} from "../../../apps/web/app/components/ui/Toast.tsx";
import {useEffect,useRef,useState} from "react";
import {Link,useLoaderData,useRevalidator,type LoaderFunctionArgs} from "react-router";
import {SITE} from "@agidawn/site";
import {adminRead} from "../../../apps/web/app/lib/admin.server.ts";
import {AdminPage,Button,ButtonLink,Card,Empty} from "../../../apps/web/app/features/admin/ui.tsx";
import {LoadFailure} from "../../../apps/web/app/features/admin/draft.tsx";
import {beijingIso} from "@agidawn/contracts/time";
import {OwnerRequestError,ownerRequest} from "../client.ts";
import type {ArticleTrash,TrashedArticle} from "../contracts.ts";

export const headers=()=>({"Cache-Control":"no-store"});
export const meta=()=>[{title:`文章回收站 · ${SITE.name} 后台`}];
export const shouldRevalidate=()=>true;
const timestamp=(iso:string)=>beijingIso(iso).slice(0,19).replace("T"," ");
export async function loader({request}:LoaderFunctionArgs){
  return {trash:await adminRead<ArticleTrash>(request,"/api/admin/reader/trash")};
}

export default function Trash(){
  const {trash}=useLoaderData<typeof loader>();
  const [restored,setRestored]=useState<{item:TrashedArticle;visible:boolean}|null>(null);
  const [busy,setBusy]=useState(""),[error,setError]=useState("");
  const notice=useRef<HTMLDivElement>(null);
  const {revalidate}=useRevalidator();
  useEffect(()=>{if(restored||error)notice.current?.focus();},[restored,error]);
  async function restore(item:TrashedArticle){
    if(busy)return;
    setBusy(item.id);setError("");setRestored(null);
    try {
      const result=await ownerRequest<{visible:boolean}>("/api/admin/reader/articles/"+encodeURIComponent(item.id)+"/restore","POST",{deletedAt:item.deletedAt});
      setRestored({item,visible:result.visible});
      toast(result.visible?"文章已恢复":"文章已恢复，仍未公开","ok",{duration:4000});
      await revalidate();
    } catch(error) {
      setError(error instanceof OwnerRequestError&&error.status===409?error.message:
        error instanceof OwnerRequestError&&error.status===404?"这篇文章已不在回收站。":"暂时无法确认恢复结果，请刷新后核对。");
    } finally {setBusy("");}
  }
  return <AdminPage title="文章回收站" subtitle="删除后保留 7 天。到期后，文章、译文、归档和相关私人记录将永久删除。时间均为北京时间。"
    actions={<ButtonLink to="/">返回文章列表</ButtonLink>}>
    {(error||restored)&&<div ref={notice} tabIndex={-1} role={error?"alert":"status"}
      className="mb-4 rounded-control bg-bg-sunk px-4 py-3 text-sm leading-relaxed focus-visible:outline-2 focus-visible:outline-accent">
      {error?<><span className="text-hot">{error}</span>
        <button type="button" className="ml-3 text-accent underline" onClick={()=>{setError("");void revalidate();}}>刷新回收站</button></>
        :restored&&<>已恢复《{restored.item.title}》。{!restored.visible&&"文章仍未公开。"}
          <Link className="ml-2 text-accent underline" to={(restored.visible?"/items/":"/admin/reader/articles/")+restored.item.id}>查看文章</Link></>}
    </div>}
    {!trash?<LoadFailure/>:!trash.items.length?<Card><Empty>回收站为空。</Empty></Card>:
      <Card pad={false} title="可恢复的文章" right={trash.items.length+" 篇"}>
        <ul className="divide-y divide-line">
          {trash.items.map(item=><li key={item.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-4">
            <div className="min-w-0 flex-1 basis-64">
              <h3 className="text-[15px] font-medium leading-relaxed">{item.title}</h3>
              <p className="mt-1 text-[13px] text-ink-3">{item.source} · <time dateTime={item.deletedAt}>{timestamp(item.deletedAt)}</time> 删除</p>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <p className="text-[13px] text-ink-2"><time dateTime={item.expiresAt}>{timestamp(item.expiresAt)}</time> 前可恢复</p>
              <Button aria-label={"恢复《"+item.title+"》"} busy={busy===item.id} disabled={!!busy} onClick={()=>restore(item)}>恢复文章</Button>
            </div>
          </li>)}
        </ul>
      </Card>}
  </AdminPage>;
}
