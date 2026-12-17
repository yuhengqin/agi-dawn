import { useState } from "react";
import { SITE } from "@agidawn/site";
import { Link, useRevalidator } from "react-router";
import { useEffect } from "react";
import type { Route } from "./+types/runs";
import { CONFIRMED_RETRY_PATH, RETRY_VERSION, type AdminRetryResult, type AdminReceiptIssue, type AdminRuns, type RetryScope } from "@agidawn/contracts/admin";
import { AdminRecord, useAdminRecord } from "../../features/admin/draft";
import { adminRead } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { HEALTH_LABEL, RECEIPT_LABEL, RUN_LABEL } from "../../features/admin/labels";
import { ago, bj, duration, num } from "../../features/admin/format";
import { AdminPage, Badge, Button, Card, DataTable, Dot, Empty, Field, Json, ReasonDialog, Select, Stat, Time } from "../../features/admin/ui";
import { StatusBar } from "../../components/ui/StatusBar";
import { loadParts } from "../../site-modules";


export async function loader({ request }: Route.LoaderArgs) {
  return adminRead<AdminRuns>(request, "/api/admin/runs");
}

export const meta: Route.MetaFunction = () => [{ title: `运行 · ${SITE.name} 后台` }];

const STATE_LABEL: Record<string, string> = { created: "排队", retry: "等待重试", active: "执行中" };

const PARTS = await loadParts((m) => m.admin?.runs);

export default function RunsAdmin({ loaderData }: Route.ComponentProps) {
  return <AdminRecord value={loaderData}>{r=><Overview r={r}/>}</AdminRecord>;
}

function Overview({r:initial}:{r:AdminRuns}) {
  const {record:r,reload}=useAdminRecord(initial,"/api/admin/runs");
  const refresh = useRevalidator();
  const { run, pending, failure } = useAdminAction();
  const [outcome,setOutcome]=useState<{message:string;receiptId?:number}|null>(null);
  const [receipt, setReceipt] = useState<AdminReceiptIssue | null>(null);
  const [billed, setBilled] = useState("");
  const [locked,setLocked]=useState<number[]>([]);
  const [checking,setChecking]=useState(false);
  const [checkMessage,setCheckMessage]=useState("");
  const needsCheck=receipt!==null&&locked.includes(receipt.id);
  async function checkReceipt(){
    if(!receipt||checking)return;
    setChecking(true);
    try{
      await reload(data=>{
        const fresh=data.receipts.issues.find(item=>item.id===receipt.id&&item.status==="unknown");
        if(!fresh){setCheckMessage("这张回执已不在待核对明细中，请关闭后查看运行与审计记录。");return;}
        setReceipt(fresh);setBilled("");
        setLocked(items=>items.filter(id=>id!==fresh.id));
        setCheckMessage("最新状态仍为未知，请核实供应商记录、重新选择计费结论并检查依据。");
      });
    }catch{setCheckMessage("无法读取最新回执，请重试核对。");}
    finally{setChecking(false);}
  }
  const [requeue, setRequeue] = useState<RetryScope | null>(null);
  const [retryFailed, setRetryFailed] = useState(false);
  const hasVersions = r.errors.length <= 20 && r.errors.every(e =>
    typeof e.error === "string" && Number.isSafeInteger(e.n) && e.n > 0 &&
    typeof e.version === "string" && RETRY_VERSION.test(e.version));
  const current = requeue && r.errors.filter(e => requeue.group === null || e.error === requeue.group);
  const unchanged = hasVersions && current && current.length === requeue.groups.length && current.every((entry,index)=>{
    const expected = requeue.groups[index]!;
    return expected.error === entry.error && expected.n === entry.n && expected.version === entry.version;
  });
  function confirmRetry(group: string | null) {
    if (!hasVersions) return;
    setRetryFailed(false);
    const groups = r.errors.filter(e => group === null || e.error === group).map(({error,n,version}) => ({error,n,version}));
    setRequeue({ group, groups });
  }

  // Live view: refresh every 20 s while visible.
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && refresh.state === "idle" && refresh.revalidate(), 20_000);
    return () => clearInterval(t);
  }, [refresh]);

  const backlog = new Map<string, Record<string, { n: number; oldest: string }>>();
  for (const q of r.queues) backlog.set(q.name, { ...(backlog.get(q.name) ?? {}), [q.state]: { n: q.n, oldest: q.oldest } });
  const queued = r.queues.filter((q) => q.state !== "active").reduce((a, q) => a + q.n, 0);
  const worker = r.processes.find((p) => p.role === "worker");
  const failing = r.jobs.filter((j) => j.status === "failed");

  return (
    <AdminPage title="运行" subtitle={<>任务、队列、信源延迟与需要人工核对的付费回执。每 20 秒自动刷新 · 最近检查 {bj(r.checkedAt)}</>}>
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="worker"
          value={<span className="inline-flex items-center gap-2 text-[18px]"><Dot tone={worker?.alive ? "ok" : "bad"} />{worker ? (worker.alive ? "运行中" : "心跳中断") : "无心跳"}</span>}
          hint={worker ? `${worker.host} · 心跳 ${ago(worker.at)}` : "worker 未上报心跳"}
        />
        <Stat label="队列积压" value={num(queued)} tone={queued > 500 ? "warn" : undefined} hint="排队与等待重试" />
        <Stat label="失败的定时任务" value={num(failing.length)} tone={failing.length ? "bad" : "ok"} hint="最近一次运行失败" />
        <Stat label="待核对回执" value={num(r.receipts.awaiting)} tone={r.receipts.awaiting ? "bad" : "ok"} hint="与导航一致 · 全部待放行的未知回执" />
      </div>


      <div className="grid gap-5 2xl:grid-cols-2">
        <Card title="队列" pad={false} scrollable>
          <DataTable
            dense
            rows={[...backlog.entries()]}
            rowKey={([name]) => name}
            empty="队列是空的"
            columns={[
              { key: "n", label: "队列", render: ([name]) => <span className="font-mono text-[12.5px]">{name}</span> },
              ...(["created", "retry", "active"] as const).map((st) => ({
                key: st,
                label: STATE_LABEL[st],
                align: "right" as const,
                render: ([, v]: [string, Record<string, { n: number; oldest: string }>]) => (v[st] ? <span title={`最早 ${bj(v[st]!.oldest, true)}`}>{num(v[st]!.n)}</span> : <span className="text-ink-4">0</span>),
              })),
              { key: "old", label: "最早排队", render: ([, v]) => <Time at={v.created?.oldest ?? v.retry?.oldest ?? null} /> },
            ]}
          />
        </Card>
        <Card title="定时任务" pad={false} scrollable>
          <DataTable
            dense
            rows={r.jobs}
            rowKey={(j) => j.job}
            columns={[
              { key: "j", label: "任务", render: (j) => <span className="font-mono text-[12.5px]">{j.job}</span> },
              { key: "s", label: "上次", render: (j) => <Badge tone={j.status === "ok" ? "ok" : j.status === "failed" ? "bad" : "muted"} title={j.error ?? undefined}>{j.status ? RUN_LABEL[j.status] ?? j.status : "运行中"}</Badge> },
              { key: "at", label: "时间", render: (j) => <Time at={j.started_at} /> },
              { key: "d", label: "耗时", align: "right", render: (j) => duration(j.started_at, j.finished_at) },
              { key: "f", label: "24h 失败", align: "right", render: (j) => (j.failed_24h ? <span className="text-hot">{j.failed_24h}/{j.runs_24h}</span> : `0/${j.runs_24h}`) },
            ]}
          />
        </Card>
      </div>

      {r.failedJobs.length > 0 && (
        <Card className="mt-5" title="24 小时内失败的队列任务" pad={false} scrollable>
          <DataTable
            dense
            rows={r.failedJobs}
            rowKey={(j) => j.name}
            columns={[
              { key: "n", label: "队列", render: (j) => <span className="font-mono text-[12.5px]">{j.name}</span> },
              { key: "c", label: "失败", align: "right", render: (j) => num(j.failed) },
              { key: "l", label: "最近", render: (j) => <Time at={j.last} /> },
              { key: "o", label: "最近错误", render: (j) => <span className="line-clamp-2 font-mono text-[11.5px] text-ink-3">{j.last_output}</span> },
            ]}
          />
        </Card>
      )}

      <div className="mt-5">
        <Card title="付费回执" right={<span>近 7 天创建 · {Object.entries(r.receipts.counts).map(([k, v]) => `${RECEIPT_LABEL[k] ?? k} ${v}`).join(" · ")}</span>} pad={false} scrollable>
          {outcome?.receiptId&&<StatusBar>{outcome.message} <Link className="underline" to={"/admin/audit?action=receipt.release&subject=receipt%3A"+outcome.receiptId}>查看放行记录</Link></StatusBar>}
          <p className="px-4 py-2 text-xs text-ink-3">最多显示 40 条，待放行优先，另含近 3 天失败、等待超过 15 分钟的请求。</p>
          <DataTable
            dense
            rows={r.receipts.issues}
            rowKey={(x) => x.id}
            empty="没有待处理的回执"
            columns={[
              { key: "id", label: "回执", render: (x) => <span className="num">#{x.id}</span> },
              { key: "s", label: "状态", render: (x) => <Badge tone={x.status === "unknown" ? "bad" : "warn"}>{RECEIPT_LABEL[x.status] ?? x.status}</Badge> },
              { key: "w", label: "服务", className: "min-w-28 [overflow-wrap:anywhere]", render: (x) => <span>{x.service}{x.model ? ` · ${x.model}` : ""}</span> },
              { key: "p", label: "用途", className: "min-w-28 [overflow-wrap:anywhere]", render: (x) => (x.subject && /^[\w-]{10,}$/.test(x.subject) && x.purpose.includes("analy") ? <Link className="text-accent" to={`/admin/content/${x.subject}`}>{x.purpose}</Link> : x.purpose) },
              { key: "e", label: "错误", render: (x) => <span className="line-clamp-2 text-[12px] text-ink-3 [overflow-wrap:anywhere]" title={x.error ?? ""}>{x.error}</span> },
              { key: "a", label: "操作", className: "sticky right-0 bg-surface", render: (x) => (x.status === "unknown" ? <Button size="sm" onClick={event => { event.currentTarget.focus({ preventScroll: true }); setCheckMessage(""); setBilled(""); setReceipt(x); }}>核对</Button> : null) },
            ]}
          />
        </Card>
      </div>

      <div className="mt-5 grid gap-5 2xl:grid-cols-2">
        <Card title="延迟或失败的信源" right={<Link className="text-accent" to="/admin/sources?health=failing">全部失败信源</Link>} pad={false} scrollable>
          <DataTable
            dense
            rows={r.lagging}
            rowKey={(s) => s.id}
            empty="信源都按时采集"
            columns={[
              { key: "n", label: "信源", className: "min-w-24", render: (s) => <Link className="text-ink hover:text-accent" to={`/admin/sources/${encodeURIComponent(s.id)}`}>{s.name}</Link> },
              { key: "h", label: "健康", render: (s) => <Badge tone={s.health === "failing" ? "bad" : s.health === "degraded" ? "warn" : "muted"}>{HEALTH_LABEL[s.health] ?? s.health}</Badge> },
              { key: "ok", label: "上次成功", render: (s) => <Time at={s.last_ok_at} /> },
              { key: "nx", label: "应抓", render: (s) => <Time at={s.next_fetch_at} /> },
              { key: "e", label: "错误", render: (s) => <span className="line-clamp-1 text-[12px] text-ink-3" title={s.last_error ?? ""}>{s.last_error}</span> },
            ]}
          />
        </Card>
        <Card
          title="近 30 天收录的处理失败文章（最多 20 组）"
          right={
            <span className="flex items-center gap-3">
              {r.retrying.count > 0 && <span>等待重试 {num(r.retrying.count)} 条 · 下一次 <Time at={r.retrying.next} /></span>}
              {r.errors.length > 0 && <Button size="sm" disabled={!hasVersions} onClick={event => { event.currentTarget.focus({ preventScroll: true }); confirmRetry(null); }}>重试所列全部</Button>}
            </span>
          }
          pad={false} scrollable
        >
          {outcome&&!outcome.receiptId&&<StatusBar>{outcome.message} <Link className="underline" to="/admin/content?issue=failed">查看仍处理失败的文章</Link></StatusBar>}
          {!hasVersions && <p role="alert" className="px-4 py-2 text-sm text-hot">无法核对文章范围，已停用重试。请刷新页面，若仍不可用，请等待服务更新完成。</p>}
          <DataTable
            dense
            rows={r.errors}
            rowKey={(e) => e.error}
            empty="没有处理失败"
            columns={[
              { key: "e", label: "错误", render: (e) => <span className="font-mono text-[11.5px] text-ink-2">{e.error || "（空错误信息）"}</span> },
              { key: "n", label: "条数", align: "right", render: (e) => num(e.n) },
              { key: "x", label: "示例", className: "whitespace-nowrap", render: (e) => <Link className="text-accent" to={`/admin/content/${e.example}`}>查看</Link> },
              { key: "l", label: "最近", render: (e) => <Time at={e.last} /> },
              { key: "a", label: "操作", align: "right", className: "sticky right-0 bg-surface", render: (e) => <Button size="sm" disabled={!hasVersions} onClick={event => { event.currentTarget.focus({ preventScroll: true }); confirmRetry(e.error); }}>重新处理</Button> },
            ]}
          />
        </Card>
      </div>

      {PARTS.map(({ name, part: Part }) => (r.modules[name] != null ? <Part key={name} data={r.modules[name]} /> : null))}

      <div className="mt-5 grid gap-5 2xl:grid-cols-2">
        <Card title="任务时间线" pad={false} scrollable>
          <DataTable
            dense
            rows={r.timeline}
            rowKey={(t) => t.id}
            columns={[
              { key: "at", label: "开始", render: (t) => <span className="num whitespace-nowrap">{bj(t.started_at)}</span> },
              { key: "j", label: "任务", render: (t) => <span className="font-mono text-[12px]">{t.job}</span> },
              { key: "s", label: "结果", render: (t) => <Badge tone={t.status === "ok" ? "ok" : t.status === "failed" ? "bad" : "muted"} title={t.error ?? undefined}>{t.status ? RUN_LABEL[t.status] ?? t.status : "运行中"}</Badge> },
              { key: "d", label: "耗时", align: "right", render: (t) => duration(t.started_at, t.finished_at) },
            ]}
          />
        </Card>
        <Card title="外部上报" pad={false} scrollable>
          {r.ingest.length ? (
            <DataTable
              dense
              rows={r.ingest}
              rowKey={(e) => `${e.client}-${e.created_at}`}
              columns={[
                { key: "at", label: "时间", render: (e) => <Time at={e.created_at} /> },
                { key: "c", label: "客户端", render: (e) => e.client },
                { key: "k", label: "类型", render: (e) => e.kind },
                { key: "s", label: "结果", render: (e) => <Badge tone={e.status === "ok" ? "ok" : e.status === "error" ? "bad" : "muted"} title={e.error ?? undefined}>{RUN_LABEL[e.status] ?? e.status}</Badge> },
                { key: "x", label: "摘要", render: (e) => <Json value={e.summary} label="摘要" /> },
              ]}
            />
          ) : (
            <Empty>还没有外部上报（采集脚本）</Empty>
          )}
        </Card>
      </div>

      {r.processes.length > 0 && (
        <Card className="mt-5" title="进程">
          <ul className="grid gap-2 text-[13px] sm:grid-cols-2 lg:grid-cols-3">
            {r.processes.map((p) => (
              <li key={p.role} className="flex items-center gap-2">
                <Dot tone={p.alive ? "ok" : "bad"} />
                <span className="font-medium">{p.role}</span>
                <span className="text-ink-3">{p.host} · pid {p.pid} · {p.release} · 启动于 {bj(p.startedAt)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <ReasonDialog
        open={!!receipt}
        title={`核对回执 #${receipt?.id ?? ""}`}
        description="自动恢复后仍未知的请求需要人工放行。核对计费情况；暂时无法核对但已获准恢复时，选择计费未知并写明授权。放行后会再次调用，可能重复计费。"
        confirmLabel="记录并放行"
        confirmDisabled={!billed || needsCheck}
        busy={checking || pending === "release-"+receipt?.id}
        onClose={() => setReceipt(null)}
        onSubmit={async note=>{
          if(!receipt||needsCheck)return false;
          setCheckMessage("");
          setOutcome(null);
          const result=await run<{id:number;status:string;requeued:boolean}>("POST", `/api/admin/receipts/${receipt.id}/release`,
            {billed:billed==="unknown"?null:billed==="true",note},
            {label:"release-"+receipt.id,success:"已放行",accept:value=>value?.id===receipt.id&&value.status==="failed"});
          if(!result)setLocked(ids=>[...ids,receipt.id]);
          else setOutcome({receiptId:receipt.id,message:"回执 #"+receipt.id+" 已放行。"+(result.requeued===true?"已新建正文任务，执行结果待核对。":"后续处理请核对运行情况。")});
          return !!result;
        }}
      >
        {needsCheck&&<div role="alert" className="text-sm text-hot">
          {failure?.label==="release-"+receipt?.id&&failure.message} 放行结果未确认，请先核对最新状态。
          <Button busy={checking} onClick={checkReceipt}>重新核对回执</Button>
        </div>}
        {checkMessage&&<p role="status">{checkMessage}</p>}
        <Field label="供应商是否计费">
          <Select required disabled={pending !== null} value={billed} onChange={(e) => setBilled(e.target.value)}>
            <option value="" disabled>请选择核对结果</option>
            <option value="false">未计费（请求没有被接受）</option>
            <option value="true">已计费（结果没有取回）</option>
            <option value="unknown">计费未知（已获准恢复）</option>
          </Select>
        </Field>
      </ReasonDialog>
      <ReasonDialog
        open={requeue !== null}
        title={requeue?.group === null ? "重试所列全部失败" : "重新处理这一类失败"}
        description={requeue && <>近 30 天收录，本次共 {requeue.groups.length} 组、{num(requeue.groups.reduce((sum,g) => sum + g.n, 0))} 篇。
          {requeue.group !== null && <strong className="block [overflow-wrap:anywhere]">{requeue.group || "（空错误信息）"}</strong>}
          重新提取正文可能产生费用，受后台预算限制。若名单变化，请刷新后重新确认。</>}
        confirmDisabled={!unchanged || retryFailed}
        confirmLabel="重新处理"
        busy={pending === "requeue"}
        onClose={() => setRequeue(null)}
        onSubmit={async reason => {
          if (!requeue || !unchanged || retryFailed) return false;
          setOutcome(null);
          const result = await run<AdminRetryResult>("POST", CONFIRMED_RETRY_PATH,
            { ...requeue, reason }, { label: "requeue",accept:value=>Number.isSafeInteger(value?.requeued)&&
              value.requeued===requeue.groups.reduce((sum,g)=>sum+g.n,0)&&Number.isSafeInteger(value.queued)&&value.queued>=0&&value.queued<=value.requeued });
          if (result) setOutcome({message:"已重置 "+result.requeued+" 篇，其中 "+result.queued+" 篇已新建队列任务。执行结果待核对。"});
          else setRetryFailed(true);
          return result !== null;
        }}
      >
        {retryFailed ? <p role="alert" className="text-sm text-hot">未能确认重试结果。请关闭对话框并刷新页面，核对处理记录后再操作。</p>
          : requeue && !unchanged ? <p role="alert" className="text-sm text-hot">文章范围已变化，请关闭对话框并刷新页面后重新确认。</p> : null}
      </ReasonDialog>
    </AdminPage>
  );
}
