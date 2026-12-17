import { StatusBar } from "../../components/ui/StatusBar";
import { SITE } from "@agidawn/site";
import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { Route } from "./+types/source";
import { supportsSourcePreview, REPLACEABLE_SOURCE_KINDS, type AdminJobResult, type AdminSource, type AdminSourceDetail, type AdminSourcePreview, type AdminSourceUpdate } from "@agidawn/contracts/admin";
import { adminRead } from "../../lib/admin.server";
import { takeTextareaDraft } from "../../lib/hydration";
import { fieldProblem, jobMessage, validPreview, useAdminAction } from "../../features/admin/action";
import { bj, duration, num } from "../../features/admin/format";
import { HEALTH_LABEL, KIND_LABEL, MODE_LABEL, TIER_LABEL, VISIBILITY_LABEL, PROCESSING_LABEL, RUN_LABEL } from "../../features/admin/labels";
import { AdminRecord, useDraftGuard, useAdminDraft, useAdminRecord } from "../../features/admin/draft";
import { ConfigFields, sourceError, templateFor, useSourceConfig } from "../../features/admin/source-config";
import { AdminPage, Badge, Button, Card, DataTable, Dot, Empty, Field, healthTone, Input, Json, KV, ReasonDialog, Select, Stat, Time } from "../../features/admin/ui";


/** X runs: pages read, and older stretches still to read (backlog) or given up (dropped). */



export async function loader({ request, params }: Route.LoaderArgs) {
  return adminRead<AdminSourceDetail>(request, `/api/admin/sources/${encodeURIComponent(params.id)}`);
}

export const meta: Route.MetaFunction = ({ loaderData }) => [{ title: `${loaderData?.source.name ?? "信源"} · ${SITE.name} 后台` }];

type Draft = Pick<AdminSource, "name" | "kind" | "interval_minutes" | "tier" | "participation_mode" | "first_party" | "site_fulltext"> & { tags: string; config: string };

function draftOf(s: AdminSource): Draft {
  return {
    name: s.name,
    kind: s.kind,
    interval_minutes: s.interval_minutes,
    tier: s.tier,
    participation_mode: s.participation_mode,
    first_party: s.first_party,
    site_fulltext: s.site_fulltext,
    tags: s.tags.join(", "),
    config: JSON.stringify(s.config, null, 2),
  };
}

const fieldLabels: Record<keyof Draft, string> = {
  name: "名称", kind: "采集方式", interval_minutes: "采集间隔", tier: "等级", participation_mode: "参与方式",
  first_party: "一手信源", site_fulltext: "站内全文", tags: "标签", config: "采集配置",
};

export default function SourceDetail({ loaderData, params }: Route.ComponentProps) {
  return <AdminRecord key={params.id} value={loaderData}>{record => <SourceEditor loaderData={record} />}</AdminRecord>;
}

function SourceEditor({ loaderData }: { loaderData: AdminSourceDetail }) {
  const {record, reload} = useAdminRecord(loaderData, "/api/admin/sources/" + encodeURIComponent(loaderData.source.id));
  const { source: s, runs, items, stats, history } = record;
  const [task,setTask]=useState("");
  const { run, pending, busy, failure, clearFailure } = useAdminAction();
  const { draft, update: setDraft, conflict, reset, notice, failed, unconfirmed } = useAdminDraft(reload, draftOf(s), fieldLabels, {
    kind: KIND_LABEL, participation_mode: MODE_LABEL, tier: TIER_LABEL,
  });
  const settings = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  useLayoutEffect(() => {
    // An edit to the server-rendered form may precede React's change handlers.
    if (restored.current) return;
    restored.current = true;
    const edits: Partial<Draft> = {};
    for (const key of Object.keys(draft) as Array<keyof Draft>) {
      const field = settings.current?.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${key}"]`);
      if (!field) continue;
      if (key === "site_fulltext" || key === "first_party") {
        if (field instanceof HTMLInputElement && field.checked !== field.defaultChecked) edits[key] = field.checked;
      } else if (key === "interval_minutes") {
        if (field.value !== String(draft[key])) edits[key] = Number(field.value);
      } else {
        const value = field instanceof HTMLTextAreaElement ? takeTextareaDraft(field) : field.value;
        if (value !== draft[key]) edits[key] = value;
      }
    }
    const feed = settings.current?.querySelector<HTMLInputElement>('[name="feedUrl"]');
    if (feed && feed.value !== String(s.config.feedUrl ?? "") && edits.config === undefined)
      edits.config = JSON.stringify({...s.config,feedUrl:feed.value},null,2);
    if (Object.keys(edits).length) setDraft({ ...draft, ...edits });
  }, []);
  const configInput = useSourceConfig();
  const [alternatives,setAlternatives] = useState<Record<string,string>>({});
  const error = sourceError(draft);
  function initialConfig(kind:string) {
    if (kind === s.kind) return draftOf(s).config;
    return templateFor(kind,s.config.publishedAfter);
  }
  function switchKind(kind:string) {
    configInput.clear();
    const fallback = initialConfig(kind);
    setAlternatives(current=>({...current,[draft.kind]:draft.config}));
    setDraft({...draft,kind,config:alternatives[kind] ?? fallback});
  }
  const editablePreview = (REPLACEABLE_SOURCE_KINDS as readonly string[]).includes(draft.kind);
  const previewKey = JSON.stringify([s.id, draft.kind, draft.config, draft.participation_mode, editablePreview ? null : s.updated_at]);
  const [lastPreview, setPreview] = useState<{ key: string; result: AdminSourcePreview } | null>(null);
  const preview = lastPreview?.key === previewKey ? lastPreview.result : null;
  const [dialog, setDialog] = useState<null | "save" | "toggle">(null);
  const base = `/api/admin/sources/${encodeURIComponent(s.id)}`;

  const patch = (): AdminSourceUpdate["patch"] | null => {
    const config = configInput.parse(draft.config, draft.kind);
    if (!config) return null;
    const next: Record<string, unknown> = {
      ...draft,
      tags: draft.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean),
      config,
      interval_minutes: Number(draft.interval_minutes),
    };
    const before = draftOf(s) as Record<string, unknown>;
    const changed: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(next)) {
      const was = k === "tags" ? s.tags : k === "config" ? s.config : before[k];
      if (JSON.stringify(v) !== JSON.stringify(was)) changed[k] = v;
    }
    if (draft.kind !== s.kind) changed.config = config;
    return changed as AdminSourceUpdate["patch"];
  };
  const fields = Object.keys(patchPreview(draft, s)) as Array<keyof Draft>;
  const changes = fields.length;
  const otherEdits = Object.entries(alternatives).some(([kind,text])=>kind!==draft.kind && text !== initialConfig(kind));
  useDraftGuard(changes > 0 || otherEdits);
  function discard() { reset(); setAlternatives({}); configInput.clear(); }

  return (
    <AdminPage
      title={
        <span className="flex flex-wrap items-center gap-2">
          {s.name}
          <Badge>{KIND_LABEL[s.kind] ?? s.kind}</Badge>
          <Badge tone={s.participation_mode === "editorial" ? "accent" : "muted"}>{MODE_LABEL[s.participation_mode]}</Badge>
        </span>
      }
      subtitle={<span className="font-mono text-[12px]">{s.id}</span>}
      actions={
        <>
          {supportsSourcePreview(draft.kind) && <Button
            busy={pending === "preview"}
            disabled={busy}
            onClick={async () => {
              const config = editablePreview ? configInput.parse(draft.config, draft.kind) : s.config;
              if (!config) return;
              if (draft.kind !== s.kind && s.config.publishedAfter) config.publishedAfter ??= s.config.publishedAfter;
              setPreview(null);
              const r = editablePreview
                ? await run<AdminSourcePreview>("POST", "/api/admin/sources/preview", { id: s.id, kind: draft.kind, config, participation_mode: draft.participation_mode }, { label: "preview", revalidate: false, accept:validPreview })
                : await run<AdminSourcePreview>("POST", `${base}/preview`, undefined, { label: "preview", revalidate: false, accept:validPreview });
              if (r) setPreview({ key: previewKey, result: r });
            }}
          >
            {editablePreview ? "预览当前配置" : "预览已保存配置"}
          </Button>}
          {s.kind !== "external" && <Button disabled={busy} busy={pending === "fetch"} onClick={async () => {
            setTask("");
            const result=await run<AdminJobResult>("POST", `${base}/fetch`, undefined, {label:"fetch"});
            if(result!==null)setTask(jobMessage(result,"采集任务"));
          }}>
            按已保存配置采集
          </Button>}
          <Button disabled={busy} tone={s.enabled ? "danger" : "primary"} onClick={event => { event.currentTarget.focus({ preventScroll: true }); setDialog("toggle"); }}>
            {s.enabled ? "暂停" : "恢复"}
          </Button>
        </>
      }
    >
      {(task||failure?.label==="fetch")&&<StatusBar error={failure?.label==="fetch"}>
        {failure?.label==="fetch"?failure.message:task} <Link className="underline" to="/admin/runs">查看运行情况</Link> · <a className="underline" href="#collection">查看采集记录</a>
      </StatusBar>}
      {failure?.label==="preview"&&<StatusBar error>{failure.message} <a href="#configuration" className="underline">核对采集配置</a></StatusBar>}
      <p className="mb-3 text-sm text-ink-3">{editablePreview?"预览使用当前草稿，不收录文章，可能产生费用。":supportsSourcePreview(s.kind)?"预览只读取已保存配置。":"此类型不支持预览。"}{s.kind!=="external" && "手动采集使用已保存配置，可能产生费用。"}</p>
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3">
        <Stat
          label="健康"
          value={
            <span className="inline-flex items-center gap-2 text-[18px]">
              <Dot tone={s.enabled ? healthTone(s.health) : "muted"} />
              {s.enabled ? HEALTH_LABEL[s.health] ?? s.health : "已暂停"}
            </span>
          }
          hint={s.fail_count ? `连续失败 ${s.fail_count} 次` : `上次成功 ${s.last_ok_at ? bj(s.last_ok_at) : "—"}`}
        />
        <Stat label="累计条目" value={num(stats.total)} />
        <Stat label="近 7 天" value={num(stats.last7d)} />
      </div>
      {s.last_error && s.health !== "ok" && <div className="mb-5 rounded-card bg-hot-soft px-4 py-3 text-[13px] text-hot ring-1 ring-hot/20">{s.last_error}</div>}

      {lastPreview && !preview && <p className="mb-5 text-sm text-ink-3" role="status">配置已变化，请重新预览。</p>}
      {preview && (
        <Card className="mb-5 [overflow-wrap:anywhere]" title={`${editablePreview ? "预览" : "已保存配置预览"}：${preview.count} 条（${preview.ms}ms，未入库）`} right={<button onClick={() => setPreview(null)}>收起</button>}>
          {preview.items.length ? (
            <ul className="space-y-2.5">
              {preview.items.map((i) => (
                <li key={i.url} className="text-[13px]">
                  <a href={i.url} target="_blank" rel="noreferrer" className="font-medium text-ink hover:text-accent">{i.title}</a>
                  <div className="text-[12px] text-ink-4">{i.publishedAt ? bj(i.publishedAt, true) : "无发布时间"} · {i.url}</div>
                  {i.excerpt && <div className="mt-0.5 line-clamp-2 text-[12.5px] text-ink-3">{i.excerpt}</div>}
                </li>
              ))}
            </ul>
          ) : (
            <Empty>没有抓到条目。检查地址、选择器或登录要求。</Empty>
          )}
        </Card>
      )}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div ref={settings} className="min-w-0 space-y-5">
          <Card title="设置" right={<span>版本 {bj(s.updated_at, true)}</span>}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="名称">
                <Input name="name" {...fieldProblem(unconfirmed?failure:null,"name")} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </Field>
              {(REPLACEABLE_SOURCE_KINDS as readonly string[]).includes(s.kind) && (
                <Field label="采集方式" hint="调整后保留信源与历史内容；请填写对应的完整配置并预览">
                  <Select name="kind" {...fieldProblem(unconfirmed?failure:null,"kind")} value={draft.kind} onChange={(e) => switchKind(e.target.value)}>
                    {REPLACEABLE_SOURCE_KINDS.map(kind => <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>)}
                  </Select>
                </Field>
              )}
              <Field label="采集间隔（分钟）">
                <Input name="interval_minutes" {...fieldProblem(unconfirmed?failure:null,"interval_minutes")} type="number" min={1} max={1440} value={draft.interval_minutes} onChange={(e) => setDraft({ ...draft, interval_minutes: Number(e.target.value) })} />
              </Field>
              <Field label="参与方式" hint="只有文章来源会公开展示；其他模式保留为内部采集">
                <Select name="participation_mode" {...fieldProblem(unconfirmed?failure:null,"participation_mode")} value={draft.participation_mode} onChange={(e) => setDraft({ ...draft, participation_mode: e.target.value })}>
                  {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Field>
              <Field label="等级" hint="仅 T1 为一手信源">
                <Select name="tier" {...fieldProblem(unconfirmed?failure:null,"tier")} value={draft.tier} onChange={(e) => setDraft({ ...draft, tier: e.target.value })}>
                  {Object.entries(TIER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Field>
              <Field label="标签（逗号分隔）">
                <Input name="tags" {...fieldProblem(unconfirmed?failure:null,"tags")} value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} />
              </Field>
              <div className="flex flex-col justify-end gap-2 text-[13px] text-ink-2">
                {([
                  ["site_fulltext", "站内可展示全文"],
                ] as const).map(([k, label]) => (
                  <label key={k} className="inline-flex items-center gap-2">
                    <input name={k} {...fieldProblem(unconfirmed?failure:null,k)} type="checkbox" className="size-4 accent-[var(--accent)]" checked={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
            <div id="configuration" className="mt-4 scroll-mt-24">
              <ConfigFields failure={failure?.label==="preview"||unconfirmed?failure:null} key={draft.kind} kind={draft.kind} text={draft.config} change={config=>{clearFailure();configInput.clear();setDraft({...draft,config});}}/>
              {error && <p role="alert" className="text-sm text-hot">{error}</p>}
              {configInput.notice}
            </div>
            {notice(!dialog&&(failure?.label==="save"||failure?.label==="toggle")?failure.message:undefined)}
            <div className="mt-4 flex items-center justify-end gap-2">
              {changes > 0 && <span className="text-[12.5px] text-ink-3">{changes} 项改动未保存</span>}
              <Button tone="ghost" disabled={(!changes && !otherEdits) || busy} onClick={discard}>还原</Button>
              <Button tone="primary" disabled={!changes || conflict || busy || !!error} onClick={event => { if (patch()) { event.currentTarget.focus({ preventScroll: true }); setDialog("save"); } }}>保存</Button>
            </div>
          </Card>

          <Card title="最近条目" pad={false}>
            <DataTable
              rows={items}
              rowKey={(r) => r.id}
              empty="还没有采集到内容"
              columns={[
                {
                  key: "t",
                  label: "标题",
                  render: (r) => (
                    <Link to={`/admin/content/${r.id}`} className="line-clamp-2 text-ink hover:text-accent">{r.public_title || r.title}</Link>
                  ),
                },
                { key: "s", label: "状态", render: (r) => <span className="flex gap-1">{r.visibility && r.visibility !== "public" && <Badge tone="warn">{VISIBILITY_LABEL[r.visibility]}</Badge>}<Badge>{PROCESSING_LABEL[r.processing_state] ?? r.processing_state}</Badge></span> },
                { key: "d", label: "发现", render: (r) => <Time at={r.discovered_at} /> },
              ]}
            />
          </Card>
        </div>

        <div className="space-y-5">
          <Card title="状态">
            <KV
              items={[
                ["上次抓取", s.last_fetch_at ? bj(s.last_fetch_at, true) : null],
                ["上次成功", s.last_ok_at ? bj(s.last_ok_at, true) : null],
                ["下次抓取", s.next_fetch_at ? bj(s.next_fetch_at, true) : null],
                ["创建", bj(s.created_at, true)],
              ]}
            />
            {s.cursor && <div className="mt-3"><Json value={s.cursor} label="游标" /></div>}
          </Card>
          <Card title={<span id="collection">采集记录</span>} pad={false}>
            <DataTable
              dense
              rows={runs}
              rowKey={(r) => r.id}
              empty="还没有采集记录"
              columns={[
                { key: "at", label: "时间", render: (r) => <span className="num [overflow-wrap:normal]">{bj(r.started_at)}</span> },
                {
                  key: "st",
                  label: "结果",
                  render: (r) => (
                    <span className="inline-flex flex-wrap gap-1">
                      <Badge tone={r.status === "ok" ? "ok" : r.status === "failed" ? "bad" : "muted"} title={r.error ?? undefined}>{RUN_LABEL[r.status] ?? r.status}</Badge>
                      {!!r.detail?.dropped && <Badge tone="bad" title="有一段更早的帖子没能读完，其中的内容可能漏采">可能漏采</Badge>}
                      {!r.detail?.dropped && !!r.detail?.backlog && <Badge tone="warn" title="帖子多于一轮能读的页数，余下的在后面几轮接着读">续读 {r.detail.backlog} 段</Badge>}
                    </span>
                  ),
                },
                { key: "n", label: "发现 / 新增", align: "right", render: (r) => `${r.found_count ?? "—"}/${r.new_count ?? "—"}` },
                { key: "ms", label: "耗时", align: "right", render: (r) => duration(r.started_at, r.finished_at) },
              ]}
            />
          </Card>
          <Card title="修改记录">
            {history.length ? (
              <ul className="space-y-3 text-[12.5px]">
                {history.map((h, i) => (
                  <li key={i}>
                    <div className="text-ink-2"><span className="font-medium">{h.action}</span> · {h.actor} · {bj(h.created_at)}</div>
                    {h.reason && <div className="text-ink-3">{h.reason}</div>}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>没有人工修改</Empty>
            )}
          </Card>
        </div>
      </div>

      <ReasonDialog
        reasonError={failure?.label===dialog&&unconfirmed?failure.fields.get("reason"):undefined}
        key={JSON.stringify(fields.map(field => [field, draft[field]]))}
        open={dialog === "save"}
        error={unconfirmed&&failure?.label==="save"?failure.message+" 请取消后核对已保存的配置。":undefined}
        retainFailedReason={changes > 0}
        title={`保存「${s.name}」的设置`}
        description={<>
          <ul className="max-h-48 space-y-2 overflow-auto">
            {fields.map(key => {
              const labels = key==="kind"?KIND_LABEL:key==="tier"?TIER_LABEL:key==="participation_mode"?MODE_LABEL:null;
              const describe = (v:Draft[keyof Draft]) => typeof v==="boolean" ? v?"是":"否" : labels?.[String(v)] ?? (String(v) || "空");
              return <li key={key}><strong>{fieldLabels[key]}</strong>　{describe(draftOf(s)[key])} → {describe(draft[key])}</li>;
            })}
          </ul>
          {draft.kind!==s.kind && <p>切换采集方式将保留历史内容和已有发布时间下限。</p>}
          {otherEdits && <p>仅保存当前方式，其他采集方式的草稿会丢弃。</p>}
          {draft.site_fulltext!==s.site_fulltext && <p>{draft.site_fulltext?"将允许站内展示全文、译文和图片，请确认已获授权。":"公开页将停止提供全文、译文和图片。"}</p>}
          {draft.participation_mode!==s.participation_mode && <p>{draft.participation_mode==="editorial"?"符合条件的文章可公开展示。":"该来源将退出公开文章列表。"}</p>}
        </>}
        confirmDisabled={conflict || !changes}
        busy={pending === "save"}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          const p = patch();
          if (!p) return false;
          const body: AdminSourceUpdate = { patch: p, version: new Date(s.updated_at).toISOString(), reason };
          const r = await run("PATCH", base, body, { label: "save", success: "信源已保存" });
          if (r !== null) discard();
          else failed();
          return r !== null;
        }}
      />
      <ReasonDialog
        reasonError={failure?.label===dialog&&unconfirmed?failure.fields.get("reason"):undefined}
        open={dialog === "toggle"}
        error={unconfirmed&&failure?.label==="toggle"?failure.message+" 请取消后核对信源状态。":undefined}
        title={(s.enabled ? "暂停" : "恢复") + `信源「${s.name}」`}
        description={s.enabled ? "暂停后不再采集，已有内容和历史保留。" : "恢复后会尝试安排一次采集，执行结果请查看采集记录。"}
        danger={s.enabled}
        confirmLabel={s.enabled ? "暂停" : "恢复"}
        busy={pending === "toggle"}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          const r = await run("PATCH", base, { patch: { enabled: !s.enabled }, version: new Date(s.updated_at).toISOString(), reason }, { label: "toggle", success: s.enabled ? "已暂停采集" : "已恢复采集" });
          if (r === null) failed();
          return r !== null;
        }}
      />
    </AdminPage>
  );
}

/** Field names that differ from the saved source (for the confirmation text). */
function patchPreview(draft: Draft, s: AdminSource): Record<string, true> {
  const out: Record<string, true> = {};
  const saved = draftOf(s);
  for (const k of Object.keys(draft) as Array<keyof Draft>) {
    if (k === "config") {
      try {
        if (JSON.stringify(JSON.parse(draft.config)) !== JSON.stringify(s.config)) out.config = true;
      } catch {
        out.config = true;
      }
    } else if (String(draft[k] ?? "") !== String(saved[k] ?? "")) out[k] = true;
  }
  return out;
}
