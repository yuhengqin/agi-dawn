import { StatusBar } from "../../components/ui/StatusBar";
import { toast } from "../../components/ui/Toast";
import { SITE, SOURCE_DEFAULTS } from "@agidawn/site";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import type { Route } from "./+types/source-new";
import { supportsSourcePreview, type AdminSourceCreated, type AdminSourcePreview } from "@agidawn/contracts/admin";
import { fieldProblem, validPreview, useAdminAction } from "../../features/admin/action";
import { useDraftGuard } from "../../features/admin/draft";
import { ConfigFields, sourceError, templateFor, useSourceConfig } from "../../features/admin/source-config";
import { bj } from "../../features/admin/format";
import { KIND_LABEL, MODE_LABEL, TIER_LABEL } from "../../features/admin/labels";
import { AdminPage, Button, Card, Empty, Field, Input, Select, ReasonDialog } from "../../features/admin/ui";

export const meta: Route.MetaFunction = () => [{ title: `新建信源 · ${SITE.name} 后台` }];



export default function NewSource() {
  const navigate = useNavigate();
  const { run, pending, failure, clearFailure } = useAdminAction();
  const initial = { id: "", name: "", kind: "rss", tier: "T2", participation_mode: "editorial", interval_minutes: SOURCE_DEFAULTS.intervalMinutes, first_party: false, site_fulltext: SOURCE_DEFAULTS.siteFulltext, tags: "" };
  const [form, setForm] = useState(initial);
  const [configs, setConfigs] = useState<Record<string, string>>({});
  const configInput = useSourceConfig();
  const [creating,setCreating] = useState(false);
  const error = sourceError(form);
  const markSaved = useDraftGuard(JSON.stringify(form)!==JSON.stringify(initial) ||
    Object.entries(configs).some(([kind,text])=>text!==templateFor(kind)));
  const [preview, setPreview] = useState<{ id: string; kind: string; config: string; mode: string; result: AdminSourcePreview } | null>(null);
  const [duplicate, setDuplicate] = useState<{ id: string; kind: string; config: string; result: { id: string; name: string } } | null>(null);
  const config = configs[form.kind] ?? templateFor(form.kind);
  const matchesCurrent = (entry: { id: string; kind: string; config: string }) =>
    entry.id === form.id && entry.kind === form.kind && entry.config === config;
  const currentPreview = preview && matchesCurrent(preview) && preview.mode === form.participation_mode ? preview.result : null;
  const currentDuplicate = duplicate && matchesCurrent(duplicate) ? duplicate.result : null;

  return (
    <AdminPage title="新建信源" subtitle="填写来源和采集方式后，可以先预览文章。创建时会检查重复地址。">
      <div className="grid gap-5 xl:grid-cols-[1fr_420px]">
        <Card title="信源定义">
          <div className="grid gap-4 sm:grid-cols-2" onChange={clearFailure}>
            <Field label="ID" hint="3–80 位小写字母、数字和连字符，创建后不可改">
              <Input {...fieldProblem(failure,"id")} value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value.toLowerCase() })} placeholder="openai-blog" />
            </Field>
            <Field label="名称">
              <Input {...fieldProblem(failure,"name")} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="OpenAI 博客" />
            </Field>
            <Field label="采集方式">
              <Select
                {...fieldProblem(failure,"kind")} value={form.kind}
                onChange={(e) => {
                  setForm({ ...form, kind: e.target.value });configInput.clear();
                }}
              >
                {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
            <Field label="采集间隔（分钟）">
              <Input type="number" min={1} max={1440} {...fieldProblem(failure,"interval_minutes")} value={form.interval_minutes} onChange={(e) => setForm({ ...form, interval_minutes: Number(e.target.value) })} />
            </Field>
            <Field label="参与方式">
              <Select {...fieldProblem(failure,"participation_mode")} value={form.participation_mode} onChange={(e) => setForm({ ...form, participation_mode: e.target.value })}>
                {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
            <Field label="等级" hint="仅将已核实为官方发布的来源设为 T1">
              <Select {...fieldProblem(failure,"tier")} value={form.tier} onChange={(e) => setForm({ ...form, tier: e.target.value })}>
                {Object.entries(TIER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
            <Field label="标签（逗号分隔）">
              <Input {...fieldProblem(failure,"tags")} value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
            </Field>
            <div className="flex flex-col justify-end gap-2 text-[13px] text-ink-2">
              {([
                ["site_fulltext", "站内可展示全文"],
              ] as const).map(([k, label]) => (
                <label key={k} className="inline-flex items-center gap-2">
                  <input {...fieldProblem(failure,k)} type="checkbox" className="size-4 accent-[var(--accent)]" checked={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.checked })} />
                  {label}
                </label>
              ))}
            </div>
          </div>
          <div className="mt-4">
            <ConfigFields failure={failure} key={form.kind} kind={form.kind} text={config} change={value=>{
              clearFailure();configInput.clear();
              setConfigs(current=>({...current,[form.kind]:value}));
            }}/>
            {configInput.notice}
            {!creating&&failure&&<StatusBar error>{failure.message} 请核对输入后再试。</StatusBar>}
          </div>
          {currentDuplicate && (
            <div className="mt-4 rounded-card bg-amber/10 px-4 py-3 text-[13px] text-ink-2 ring-1 ring-amber/25">
              这个地址已经在监控：<Link className="font-medium text-accent" to={`/admin/sources/${encodeURIComponent(currentDuplicate.id)}`}>{currentDuplicate.name}</Link>（{currentDuplicate.id}）。没有新建。
            </div>
          )}
          {error && (form.id || form.name || form.interval_minutes!==initial.interval_minutes) && <p role="status" className="mt-3 text-sm text-hot">{error}</p>}
          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            {supportsSourcePreview(form.kind) ? <Button
              busy={pending === "preview"}
              disabled={!!pending}
              onClick={async () => {
                const c = configInput.parse(config, form.kind);
                if (!c) return;
                const key = { id: form.id, kind: form.kind, config };
                setPreview(null);
                const r = await run<AdminSourcePreview>("POST", "/api/admin/sources/preview", { id: form.id || "draft", kind: form.kind, config: c, participation_mode: form.participation_mode }, { label: "preview", revalidate: false, accept:validPreview });
                if (r) setPreview({ ...key, mode: form.participation_mode, result: r });
              }}
            >
              预览抓取
            </Button> : <span className="text-sm text-ink-3">此类型不支持预览</span>}
            <Button tone="primary" disabled={!!pending || !!error} onClick={e=>{
              if (!configInput.parse(config,form.kind)) return;
              e.currentTarget.focus();
              setCreating(true);
            }}>创建</Button>
            <ReasonDialog open={creating} error={failure?.label==="create"?failure.message+" 请取消后核对输入。":undefined} onClose={()=>setCreating(false)} title={`创建信源「${form.name}」`}
              description={`${form.id} · ${KIND_LABEL[form.kind]} · 每 ${form.interval_minutes} 分钟 · ${MODE_LABEL[form.participation_mode]}。创建后启用。 ${form.site_fulltext?"允许站内展示全文，请确认已获授权。":"公开页面只展示摘要和链接。"}`}
              confirmLabel="确认创建" requireReason={false} showReason={false} busy={pending==="create"}
              onSubmit={async () => {
                const c = configInput.parse(config, form.kind);
                if (!c || error) return false;
                const key = { id: form.id, kind: form.kind, config };
                const r = await run<AdminSourceCreated>(
                  "POST",
                  "/api/admin/sources",
                  { ...form, tags: form.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean), config: c },
                  { label: "create", revalidate: false, accept:r=>r?.created===true?!!r.source?.id:r?.created===false&&!!r.duplicate?.id },
                );
                if (!r) return false;
                if (r.created) { markSaved(); toast("信源已创建","ok",{key:"/api/admin/sources"}); void navigate(`/admin/sources/${encodeURIComponent(r.source.id)}`); }
                else setDuplicate({ ...key, result: r.duplicate });
                return true;
              }}>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-xs">{config}</pre>
            </ReasonDialog>
          </div>
        </Card>
        <Card title={currentPreview ? `预览：${currentPreview.count} 条（${currentPreview.ms}ms）` : "预览"}>
          {!currentPreview ? (
            <Empty>{preview ? "配置已变化，请重新预览。" : supportsSourcePreview(form.kind) ? "预览抓取使用当前草稿，不收录文章。外部请求可能产生费用。" : "此类型没有可预览的文章列表。"}</Empty>
          ) : currentPreview.items.length ? (
            <ul className="space-y-3">
              {currentPreview.items.map((i) => (
                <li key={i.url} className="text-[13px] [overflow-wrap:anywhere]">
                  <a href={i.url} target="_blank" rel="noreferrer" className="font-medium text-ink hover:text-accent">{i.title}</a>
                  <div className="text-[12px] text-ink-4">{i.publishedAt ? bj(i.publishedAt, true) : "无发布时间"}</div>
                  {i.excerpt && <div className="mt-0.5 line-clamp-2 text-[12.5px] text-ink-3">{i.excerpt}</div>}
                </li>
              ))}
            </ul>
          ) : (
            <Empty>没有抓到条目。</Empty>
          )}
        </Card>
      </div>
    </AdminPage>
  );
}
