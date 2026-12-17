import { StatusBar } from "../../components/ui/StatusBar";
import { ADMIN, SITE } from "@agidawn/site";
import { useCallback, useEffect, useState } from "react";
import { Form, Link, useLocation } from "react-router";
import type { Route } from "./+types/feedback";
import type { AdminFeedback, AdminFeedbackRow } from "@agidawn/contracts/admin";
import { adminRead } from "../../lib/admin.server";
import { fieldProblem, useAdminAction } from "../../features/admin/action";
import { AdminRecord, useDraftGuard, useAdminDraft, useAdminRecord } from "../../features/admin/draft";
import { bj } from "../../features/admin/format";
import { FEEDBACK_STATUS } from "../../features/admin/labels";
import { AdminPage, Badge, Button, Card, Empty, FilterChips, Input, Pager, ReasonDialog, Select, Textarea, Time, useAdminFilters } from "../../features/admin/ui";



export async function loader({ request }: Route.LoaderArgs) {
  return adminRead<AdminFeedback>(request, `/api/admin/feedback${new URL(request.url).search}`);
}

export const meta: Route.MetaFunction = () => [{ title: `反馈 · ${SITE.name} 后台` }];

const TONE: Record<string, "accent" | "warn" | "ok" | "muted"> = { new: "accent", triaged: "warn", replied: "ok", resolved: "ok", spam: "muted" };

type Baseline = Pick<AdminFeedbackRow, "id" | "status" | "note" | "updated_at">;

function FeedbackCard({ row, baseline, track, reload, onErase }: {
  onErase: () => void;
  reload: () => Promise<void>;
  row?: AdminFeedbackRow;
  baseline: Baseline;
  track: (baseline: Baseline, dirty: boolean) => void;
}) {
  const { run, pending, busy, failure } = useAdminAction();
  const { draft, dirty, update, reset, conflict, notice, failed, unconfirmed } = useAdminDraft(reload,
    { status: baseline.status, note: baseline.note ?? "" }, { status: "处理状态", note: "处理备注" }, { status: FEEDBACK_STATUS }
  );
  useEffect(() => { track(baseline, dirty); }, [baseline, dirty, track]);
  const [dialog, setDialog] = useState<null | "ban" | "email-ban" | "erase">(null);
  if (!row) return <article className="space-y-2 rounded-panel border border-line p-4 text-sm [overflow-wrap:anywhere]">
    <p role="status">反馈 #{baseline.id} 已移出本页。草稿已保留，找到该条反馈后可继续核对。</p>
    <p>拟改为{FEEDBACK_STATUS[draft.status] ?? draft.status}</p>
    <p className="whitespace-pre-wrap">处理备注　{draft.note || "无"}</p>
    <Link to="/admin/feedback" className="mr-4 text-accent underline">查看全部反馈</Link>
    <Button onClick={reset}>放弃本项草稿</Button>
  </article>;
  const f = row;
  const erased = f.content==="（已按要求删除）";
  const base = `/api/admin/feedback/${f.id}`;
  const version = new Date(f.updated_at).toISOString();
  return (
    <article className="min-w-0 rounded-panel bg-surface p-4 [overflow-wrap:anywhere] ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
        <span className="num font-medium text-ink-2">#{f.id}</span>
        <Badge tone={TONE[f.status] ?? "muted"}>{FEEDBACK_STATUS[f.status] ?? f.status}</Badge>
        <Time at={f.created_at} />
        {f.email && <a className="text-accent" href={`mailto:${f.email}`}>{f.email}</a>}
        {f.page_url && <a className="min-w-0 hover:text-accent" href={f.page_url} target="_blank" rel="noreferrer">{f.page_url}</a>}
        {f.from_source > 1 && <Badge tone="info" title="同一来源（IP 与浏览器家族的不可逆标识）">同来源 {f.from_source} 条</Badge>}
        {f.banned && <Badge tone="bad">来源已封禁</Badge>}
        {f.email_banned && <Badge tone="bad">邮箱已临时封禁</Badge>}
        {!f.forwarded_at && f.status === "new" && (
          <Badge tone="warn" title={f.forward_error && f.forward_error !== "pending" ? `还没有转发到内部飞书群：${f.forward_error}` : "还没有转发到内部飞书群"}>未转发</Badge>
        )}
      </div>
      <p className="mt-2.5 whitespace-pre-wrap text-[14px] leading-relaxed text-ink">{f.content}</p>
      {f.screenshot === "local" && (
        <a href={`${base}/screenshot`} target="_blank" rel="noreferrer" className="mt-2 inline-block">
          <img src={`${base}/screenshot`} alt="反馈截图" loading="lazy" className="max-h-48 rounded-control ring-1 ring-line" />
        </a>
      )}
      {f.screenshot === "feishu" && <p className="mt-2 text-[12.5px] text-ink-4">截图已随反馈转到内部飞书群。</p>}
      {f.screenshot === "gone" && <p className="mt-2 text-[12.5px] text-ink-4">截图未能转到飞书，已删除。</p>}
      <div className="mt-3 grid gap-2 sm:grid-cols-[140px_minmax(0,1fr)_auto] sm:items-start">
        <Select
          aria-label="处理状态" {...fieldProblem(unconfirmed?failure:null,"status")}
          value={draft.status}
          disabled={busy}
          onChange={(e) => update({ ...draft, status: e.target.value })}
        >
          {Object.entries(FEEDBACK_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <Textarea {...fieldProblem(unconfirmed?failure:null,"note")} aria-label="处理备注" disabled={busy} rows={1} className="!min-h-[38px]" placeholder="处理备注（仅内部可见）" value={draft.note} onChange={(e) => update({ ...draft, note: e.target.value })} />
        <Button tone="primary" disabled={!dirty || busy || conflict} busy={pending === "save"} onClick={async () => {
          const result = await run("PATCH", base, { status: draft.status, note: draft.note || null, version }, { label: "save", success: "状态和备注已保存" });
          if (result !== null) reset();
          else failed();
        }}>保存处理结果</Button>
      </div>
      {notice(failure?.label==="save"?failure.message:undefined)}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-ink-3" role="status">{dirty && "处理结果未保存"}</span>
        <details>
          <summary className="cursor-pointer py-1 text-sm text-ink-3">更多操作</summary>
        <fieldset disabled={busy} className="flex min-w-0 flex-wrap gap-1.5">
          <Button tone="ghost" onClick={event => { event.currentTarget.focus({ preventScroll: true }); setDialog(f.banned ? null : "ban"); }} disabled={f.banned} title="拒绝这个来源的后续反馈">封禁来源</Button>
          {f.email && <Button tone="ghost" onClick={event => { event.currentTarget.focus({ preventScroll: true }); setDialog("email-ban"); }} disabled={f.email_banned} title="拒绝填写这个邮箱的反馈，48 小时后自动解除">临时封禁邮箱</Button>}
          <Button tone="ghost" disabled={erased} onClick={event => { event.currentTarget.focus({ preventScroll: true }); setDialog("erase"); }} title="按隐私说明删除提交者的资料">删除资料</Button>
        </fieldset>
        </details>
      </div>
      <ReasonDialog
        reasonError={failure?.label===dialog?failure.fields.get("reason"):undefined}
        open={dialog === "ban"}
        title={`封禁反馈 #${f.id} 的来源`}
        description={`同一来源之后提交反馈会被拒绝。来源标识不可还原成 IP。${ADMIN.banNote ?? ""}`}
        danger busy={busy} retainFailedReason
        error={failure?.label===dialog?failure.message:undefined}
        confirmLabel="封禁"
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("POST", "/api/admin/feedback-bans", { sourceHash: f.source_hash, reason }, { label: "ban", success: "已封禁" })) !== null}
      />
      <ReasonDialog
        reasonError={failure?.label===dialog?failure.fields.get("reason"):undefined}
        open={dialog === "email-ban"}
        title={`临时封禁反馈 #${f.id} 的邮箱 ${f.email}`}
        description="填写这个邮箱的反馈将暂停 48 小时，换网络或浏览器也生效。邮箱未经验证，请只在确认持续滥用后使用；不会连带封禁其他邮箱或访问网页。"
        danger busy={busy} retainFailedReason
        error={failure?.label===dialog?failure.message:undefined}
        confirmLabel="封禁 48 小时"
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("POST", "/api/admin/feedback-bans", { feedbackId: f.id, reason }, { label: "email-ban", success: "邮箱已临时封禁 48 小时" })) !== null}
      />
      <ReasonDialog
        reasonError={failure?.label===dialog?failure.fields.get("reason"):undefined}
        open={dialog === "erase"}
        title={`删除反馈 #${f.id} 的提交者资料`}
        description={`“${f.content.slice(0,80)}” 的正文、邮箱、页面地址和截图将永久删除，只保留处理记录。`}
        danger busy={busy} retainFailedReason
        error={failure?.label===dialog?failure.message:undefined}
        confirmLabel="删除"
        onClose={() => setDialog(null)}
        onSubmit={async reason => {
          const result = await run("POST", `${base}/erase`, { reason }, { label: "erase", success: "资料已删除" });
          if (result !== null) onErase();
          return result !== null;
        }}
      />
    </article>
  );
}

export default function FeedbackAdmin({ loaderData }: Route.ComponentProps) {
  const { sp, formKey, filtering, search, setSearch } = useAdminFilters();
  const counts = loaderData?.counts;
  const total = counts && Object.values(counts).reduce((a,b)=>a+b,0);
  return (
    <AdminPage title="反馈" subtitle={ADMIN.feedbackNote}>
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <FilterChips search={search}
          param="status"
          options={[{ value: "", label: "全部", count: total }, ...Object.entries(FEEDBACK_STATUS).map(([k, v]) => ({ value: k, label: v, count: counts ? counts[k] ?? 0 : undefined }))]}
        />
        <Form key={formKey} method="get" className="flex w-full max-w-xs gap-2">
          {sp.get("status") && <input type="hidden" name="status" value={sp.get("status")!} />}
          <Input name="q" disabled={filtering} defaultValue={sp.get("q") ?? ""} onChange={event => setSearch(event.target.value)} placeholder="搜索内容、邮箱、页面" aria-label="搜索反馈" />
          <Button type="submit" tone="primary" busy={filtering}>搜索</Button>
        </Form>
      </div>
      <AdminRecord value={loaderData}>{record => <Editor loaderData={record}/>}</AdminRecord>
    </AdminPage>
  );
}

function Editor({ loaderData }: {loaderData: AdminFeedback}) {
  const {record, reload} = useAdminRecord(loaderData, "/api/admin/feedback" + useLocation().search);
  const { rows, bans, page } = record;
  const { run, busy, pending, failure } = useAdminAction();
  // Keep editors mounted across revalidation or filter changes, without retaining submitted personal details.
  const [pinned, setPinned] = useState<Baseline[]>([]);
  useDraftGuard(pinned.length > 0);
  const track = useCallback(({ id, status, note, updated_at }: Baseline, dirty: boolean) => {
    setPinned(current => {
      const existing = current.find(item => item.id === id);
      if (!dirty) return existing ? current.filter(item => item.id !== id) : current;
      if (existing?.updated_at === updated_at) return current;
      return [...current.filter(item => item.id !== id), { id, status, note, updated_at }];
    });
  }, []);
  // A list response started before a confirmed erasure can still contain the old submission.
  const [erased,setErased] = useState<number[]>([]);
  const byId = new Map(rows.map(row => [row.id, erased.includes(row.id)
    ? {...row,content:"（已按要求删除）",email:null,page_url:null,screenshot:null} : row]));
  const editors = [...pinned.filter(item => !byId.has(item.id)), ...rows];
  return <>
      <div className="space-y-3">
        {editors.map(item => <FeedbackCard onErase={()=>setErased(ids=>[...ids,item.id])} reload={reload} key={item.id} baseline={item} row={byId.get(item.id)} track={track} />)}
        {!rows.length && <Card><Empty>没有符合条件的反馈</Empty></Card>}
      </div>
      <Pager page={page} hasMore={rows.length === 50} />
      {bans.length > 0 && (
        <Card className="mt-8" title="反馈封禁">
          <ul className="space-y-2 text-[13px]">
            {bans.map((b) => (
              <li key={b.source_hash} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {b.source_hash.startsWith("email:") ? "邮箱" : "来源"} · <span className="break-all font-mono text-[12px] text-ink-3">{b.source_hash}</span> · {b.reason} · {b.created_by} · {bj(b.created_at, true)}
                  {b.expires_at && <span> · {bj(b.expires_at, true)} 自动解除</span>}
                </span>
                {failure?.label==="unban-"+b.source_hash&&<StatusBar error>{failure.message}</StatusBar>}
                <Button size="sm" tone="ghost" busy={pending==="unban-"+b.source_hash} disabled={busy} onClick={() => run("DELETE", `/api/admin/feedback-bans/${encodeURIComponent(b.source_hash)}`, undefined, { label: `unban-${b.source_hash}`, success: "已解除封禁" })}>
                  解除
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>;
}
