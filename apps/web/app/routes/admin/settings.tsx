import { StatusBar } from "../../components/ui/StatusBar";
import { ADMIN, SITE } from "@agidawn/site";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Route } from "./+types/settings";
import { useAdminRecord, AdminRecord, useDraftGuard, useAdminDraft } from "../../features/admin/draft";
import type { BudgetUpdate, AdminSettings } from "@agidawn/contracts/admin";
import { adminRead } from "../../lib/admin.server";
import { fieldProblem, useAdminAction } from "../../features/admin/action";
import { num } from "../../features/admin/format";
import { AdminPage, Badge, Button, Card, DataTable, Input, ReasonDialog } from "../../features/admin/ui";

export async function loader({ request }: Route.LoaderArgs) {
  return adminRead<AdminSettings>(request, "/api/admin/settings");
}

export const meta: Route.MetaFunction = () => [{ title: `设置 · ${SITE.name} 后台` }];

function QrSlot({ slot, label, src }: { slot: "wechatQr" | "feishuQr"; label: string; src: string | null }) {
  const { run, busy, failure, clearFailure } = useAdminAction();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [selected,setSelected]=useState<File|null>(null);
  const [reading,setReading]=useState(false);
  async function upload(file:File){
    if(busy||reading)return;
    clearFailure();
    setError("");
    setSelected(null);
    if(file.size>2*1024*1024){setError("请选择不超过 2 MB 的图片。");return;}
    setReading(true);
    let image:string;
    try{
      image=await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(String(reader.result));
        reader.onabort=reader.onerror=()=>reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
      });
    }catch{
      setError("无法读取图片，请重新选择文件。");
      return;
    }finally{setReading(false);}
    const result=await run<AdminSettings["contact"]>("POST","/api/admin/settings/contact-qr",{slot,image},
      {label:"qr-"+slot,success:label+"已保存，当前关于页不展示二维码。",accept:value=>!!value?.[slot]});
    if(!result)setSelected(file);
  }
  return (
    <div className="flex items-center gap-4">
      {src ? <img src={src} alt={label} className="size-28 rounded-card bg-white object-contain p-1.5 ring-1 ring-line" /> : <div className="flex size-28 shrink-0 items-center justify-center rounded-card bg-surface text-sm text-ink-4 ring-1 ring-line">未设置</div>}
      <div>
        <div className="text-[14px] font-medium text-ink">{label}</div>
        <div className="mt-0.5 break-all font-mono text-[11.5px] text-ink-4">{src}</div>
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          aria-label={label+"图片"}
          disabled={busy||reading}
          onChange={e=>{
            const file=e.target.files?.[0];
            e.target.value="";
            if(file)void upload(file);
          }}
        />
        <Button className="mt-2" size="sm" busy={busy||reading} onClick={() => input.current?.click()}>更换图片</Button>
        {(error||failure)&&<StatusBar error>{error||failure?.message}
          {selected&&<> {selected.name} <button type="button" className="underline" disabled={busy||reading} onClick={()=>void upload(selected)}>重试上传</button></>}
        </StatusBar>}
      </div>
    </div>
  );
}

function BudgetRow({ b, reload, track }: { track: (id:string, dirty:boolean) => void; reload: () => Promise<void>; b: AdminSettings["budgets"][number] }) {
  const { run, pending, failure } = useAdminAction();
  const id = useId();
  const {draft: v, update: setV, failed, conflict, notice, dirty, unconfirmed} = useAdminDraft(reload,
    { perMinute: String(b.per_minute), perHour: String(b.per_hour), perDay: String(b.per_day) },
    { perMinute: "每分钟", perHour: "每小时", perDay: "每天" });
  const [open, setOpen] = useState(false);
  const issue=notice(open?undefined:failure?.message);
  const windows = [
    { key: "perMinute", label: "每分钟", before: b.per_minute },
    { key: "perHour", label: "每小时", before: b.per_hour },
    { key: "perDay", label: "每天", before: b.per_day },
  ] as const;
  const isValid = (value: string) => /^\d+$/.test(value) && Number(value) <= 2147483647;
  const valid = windows.every(({ key }) => isValid(v[key]));
  const changes = windows.filter(({ key, before }) => isValid(v[key]) && Number(v[key]) !== before);
  const [submitted,setSubmitted] = useState("");
  const changed = (!valid || changes.length > 0) && submitted !== JSON.stringify(v);
  useEffect(() => {
    track(id, changed);
    return () => track(id, false);
  }, [changed, id, track]);
  const stopsService = changes.some(({ key, before }) => before !== 0 && Number(v[key]) === 0);
  return (
    <><tr className="border-b border-line/70 last:border-0">
      <td className="px-3 py-2 text-[12.5px]"><strong>{b.service}</strong>
        <div className="mt-1">{windows.some(w=>w.before===0) ? <Badge>已停用</Badge>
          : b.used_day>=b.per_day || b.used_hour>=b.per_hour ? <Badge tone="warn">已达上限</Badge> : <Badge tone="ok">小时、日有余量</Badge>}</div>
      </td>
      {windows.map(({ key, label }) => {
        const invalid = !isValid(v[key]);
        const errorId = `${id}-${key}-error`;
        return (
          <td key={key} className="px-3 py-2">
            <Input type="number" min={0} max={2147483647} step={1} required aria-label={`${b.service} ${label}`} aria-invalid={invalid} {...fieldProblem(unconfirmed?failure:null,key)} aria-describedby={invalid ? errorId : undefined} className="!w-24 !py-1 text-right" value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value })} />
            {invalid && <div id={errorId} className="mt-1 text-[12px] text-hot">请输入 0 到 2147483647 的整数</div>}
          </td>
        );
      })}
      <td className="num px-3 py-2 text-right text-ink-3">{num(b.used_hour)} / {num(b.used_day)}</td>
      <td className="px-3 py-2 text-right">
        <Button size="sm" tone="primary" disabled={conflict || !valid || changes.length === 0} onClick={event => { event.currentTarget.focus({ preventScroll: true }); setOpen(true); }}>保存</Button>
        <ReasonDialog
          reasonError={unconfirmed?failure?.fields.get("reason"):undefined}
          open={open}
          className="text-left text-[13px]"
          title={`调整 ${b.service} 的请求上限`}
          description={`上限是付费请求的熔断：超过后请求暂停并按窗口重试。填 0 表示立即停用这个服务。${ADMIN.budgetNote ?? ""} ${changes.map(({ key, label, before }) => `${label}：${before} → ${Number(v[key])}`).join("；")}。${stopsService ? `此更改将立即停用 ${b.service} 服务。` : ""}`}
          confirmLabel="保存"
          error={unconfirmed&&failure?failure.message+" 请取消后核对请求上限。":undefined}
          retainFailedReason={dirty}
          busy={pending === "budget"}
          onClose={() => setOpen(false)}
          onSubmit={async reason => {
            if (!valid || conflict) return false;
            const body: BudgetUpdate = { version: b.updated_at, perMinute: Number(v.perMinute),
              perHour: Number(v.perHour), perDay: Number(v.perDay), reason };
            const result = await run("PUT", `/api/admin/budgets/${encodeURIComponent(b.service)}`, body,
              { label: "budget", success: "上限已更新" });
            if (result === null) failed();
            else setSubmitted(JSON.stringify(v));
            return result !== null;
          }}
        />
      </td>
    </tr>{issue && <tr><td className="px-3" colSpan={6}>{issue}</td></tr>}</>
  );
}

export default function SettingsAdmin({ loaderData }: Route.ComponentProps) {
  return <AdminRecord value={loaderData}>{record => <Editor loaderData={record} />}</AdminRecord>;
}

function Editor({ loaderData }: {loaderData: AdminSettings}) {
  const [drafts, setDrafts] = useState<string[]>([]);
  const track = useCallback((id:string, dirty:boolean) => setDrafts(current =>
    current.includes(id) === dirty ? current : dirty ? [...current,id] : current.filter(key=>key!==id)), []);
  useDraftGuard(drafts.length > 0);
  const {record: s, reload} = useAdminRecord(loaderData, "/api/admin/settings");
  return (
    <AdminPage title="设置" subtitle="各时段分别限额，任一项填 0 会停用该服务。用量按实际请求次数统计，修改会写入审计记录。">
      <Card className="mt-5" title="付费请求上限" right={<span>已用：近 1 小时 / 近 24 小时</span>} pad={false}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-[12px] text-ink-3">
                <th className="px-3 py-2 font-medium">服务</th>
                <th className="px-3 py-2 font-medium">每分钟</th>
                <th className="px-3 py-2 font-medium">每小时</th>
                <th className="px-3 py-2 font-medium">每天</th>
                <th className="px-3 py-2 text-right font-medium">已用</th>
                <th />
              </tr>
            </thead>
            <tbody>{s.budgets.map((b) => <BudgetRow track={track} key={b.service} reload={reload} b={b} />)}</tbody>
          </table>
        </div>
      </Card>
      <details className="mt-5 rounded-panel bg-surface p-4 ring-1 ring-line">
        <summary className="cursor-pointer text-sm font-medium">联系二维码（关于页暂不展示）</summary>
        <div className="mt-3">
        <p className="mb-4 text-sm text-ink-3">当前关于页不展示二维码。更换图片只会更新已保存的配置。</p>
        <div className="grid gap-5 xl:grid-cols-2">
          <QrSlot slot="wechatQr" label="微信公众号二维码" src={s.contact.wechatQr} />
          <QrSlot slot="feishuQr" label="飞书群二维码" src={s.contact.feishuQr} />
        </div>
      </div>
      </details>
    </AdminPage>
  );
}
