import { SITE, SOURCE_DEFAULTS } from "@agidawn/site";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import type { Route } from "./+types/source-new";
import type { AdminSourceCreated, AdminSourcePreview } from "@agidawn/contracts/admin";
import { useAdminAction } from "../../features/admin/action";
import { useSourceConfig } from "../../features/admin/source-config";
import { bj } from "../../features/admin/format";
import { KIND_LABEL, MODE_LABEL, TIER_LABEL } from "../../features/admin/labels";
import { AdminPage, Button, Card, Empty, Field, Input, Select, Textarea } from "../../features/admin/ui";

export const meta: Route.MetaFunction = () => [{ title: `新建信源 · ${SITE.name} 后台` }];

const TEMPLATES: Record<string, Record<string, unknown>> = {
  rss: { feedUrl: "https://example.com/feed.xml" },
  web_list: { url: "https://example.com/blog", baseUrl: "https://example.com", itemSelector: "article", linkSelector: "a", titleSelector: "h2", allowUrlPrefixes: ["https://example.com/blog/"] },
  json_list: { url: "https://example.com/api/posts", mode: "json_api", method: "GET", itemsPath: "data.items", titlePaths: ["title"], urlTemplate: "{raw:url}", summaryPaths: ["summary"] },
  x_search: { query: "from:handle -filter:replies", searchType: "Latest" },
  mp_account: { ghid: "gh_", nickname: "" },
  external: {},
};


export default function NewSource() {
  const navigate = useNavigate();
  const { run, pending } = useAdminAction();
  const [form, setForm] = useState({ id: "", name: "", kind: "rss", tier: "T2", participation_mode: "editorial", interval_minutes: SOURCE_DEFAULTS.intervalMinutes, first_party: false, site_fulltext: SOURCE_DEFAULTS.siteFulltext, tags: "" });
  const [configs, setConfigs] = useState<Record<string, string>>({ rss: JSON.stringify(TEMPLATES.rss, null, 2) });
  const configInput = useSourceConfig();
  const [preview, setPreview] = useState<{ id: string; kind: string; config: string; mode: string; result: AdminSourcePreview } | null>(null);
  const [duplicate, setDuplicate] = useState<{ id: string; kind: string; config: string; result: { id: string; name: string } } | null>(null);
  const config = configs[form.kind] ?? JSON.stringify(TEMPLATES[form.kind] ?? {}, null, 2);
  const matchesCurrent = (entry: { id: string; kind: string; config: string }) =>
    entry.id === form.id && entry.kind === form.kind && entry.config === config;
  const currentPreview = preview && matchesCurrent(preview) && preview.mode === form.participation_mode ? preview.result : null;
  const currentDuplicate = duplicate && matchesCurrent(duplicate) ? duplicate.result : null;

  return (
    <AdminPage title="新建信源" subtitle="填写来源和采集方式后，可以先预览文章。创建时会检查重复地址。">
      <div className="grid gap-5 xl:grid-cols-[1fr_420px]">
        <Card title="信源定义">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="ID" hint="小写字母、数字和连字符，创建后不可改">
              <Input value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value.toLowerCase() })} placeholder="openai-blog" />
            </Field>
            <Field label="名称">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="OpenAI 博客" />
            </Field>
            <Field label="采集方式">
              <Select
                value={form.kind}
                onChange={(e) => {
                  setForm({ ...form, kind: e.target.value });configInput.clear();
                }}
              >
                {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
            <Field label="采集间隔（分钟）">
              <Input type="number" min={1} max={1440} value={form.interval_minutes} onChange={(e) => setForm({ ...form, interval_minutes: Number(e.target.value) })} />
            </Field>
            <Field label="参与方式">
              <Select value={form.participation_mode} onChange={(e) => setForm({ ...form, participation_mode: e.target.value })}>
                {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
            <Field label="等级" hint="仅将已核实为官方发布的来源设为 T1">
              <Select value={form.tier} onChange={(e) => setForm({ ...form, tier: e.target.value })}>
                {Object.entries(TIER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
            <Field label="标签（逗号分隔）">
              <Input value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
            </Field>
            <div className="flex flex-col justify-end gap-2 text-[13px] text-ink-2">
              {([
                ["site_fulltext", "站内可展示全文"],
              ] as const).map(([k, label]) => (
                <label key={k} className="inline-flex items-center gap-2">
                  <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.checked })} />
                  {label}
                </label>
              ))}
            </div>
          </div>
          <div className="mt-4">
            <Field label="采集配置（JSON）">
              <Textarea className="font-mono !text-[12px]" rows={10} value={config} onChange={(e) => {
                const value = e.target.value;
                configInput.clear();
                setConfigs((current) => ({ ...current, [form.kind]: value }));
              }} spellCheck={false} />
            </Field>
            {configInput.notice}
          </div>
          {currentDuplicate && (
            <div className="mt-4 rounded-card bg-amber/10 px-4 py-3 text-[13px] text-ink-2 ring-1 ring-amber/25">
              这个地址已经在监控：<Link className="font-medium text-accent" to={`/admin/sources/${encodeURIComponent(currentDuplicate.id)}`}>{currentDuplicate.name}</Link>（{currentDuplicate.id}）。没有新建。
            </div>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <Button
              busy={pending === "preview"}
              disabled={!!pending}
              onClick={async () => {
                const c = configInput.parse(config);
                if (!c) return;
                const key = { id: form.id, kind: form.kind, config };
                setPreview(null);
                const r = await run<AdminSourcePreview>("POST", "/api/admin/sources/preview", { id: form.id || "draft", kind: form.kind, config: c, participation_mode: form.participation_mode }, { label: "preview", revalidate: false });
                if (r) setPreview({ ...key, mode: form.participation_mode, result: r });
              }}
            >
              预览抓取
            </Button>
            <Button
              tone="primary"
              busy={pending === "create"}
              disabled={!!pending || !form.id || !form.name}
              onClick={async () => {
                const c = configInput.parse(config);
                if (!c) return;
                const key = { id: form.id, kind: form.kind, config };
                const r = await run<AdminSourceCreated>(
                  "POST",
                  "/api/admin/sources",
                  { ...form, tags: form.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean), config: c },
                  { label: "create", revalidate: false },
                );
                if (!r) return;
                if (r.created) navigate(`/admin/sources/${encodeURIComponent(r.source.id)}`);
                else setDuplicate({ ...key, result: r.duplicate });
              }}
            >
              创建
            </Button>
          </div>
        </Card>
        <Card title={currentPreview ? `预览：${currentPreview.count} 条（${currentPreview.ms}ms）` : "预览"}>
          {!currentPreview ? (
            <Empty>{preview ? "配置已变化，请重新预览。" : "填好配置后点“预览抓取”，这里显示将会采集到的条目（不入库）。"}</Empty>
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
