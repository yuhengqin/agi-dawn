import { SITE } from "@agidawn/site";
import { Form, Link, useNavigate } from "react-router";
import type { Route } from "./+types/content";
import type { AdminContentRow, AdminContentSearch } from "@agidawn/contracts/admin";
import { adminRead } from "../../lib/admin.server";
import { LoadFailure } from "../../features/admin/draft";
import { PROCESSING_LABEL, VISIBILITY_LABEL } from "../../features/admin/labels";
import { AdminPage, Badge, Button, Card, DataTable, Empty, FilterChips, Input, Time, useAdminFilters } from "../../features/admin/ui";


export async function loader({ request }: Route.LoaderArgs) {
  const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  const issue = new URL(request.url).searchParams.get("issue") ?? "";
  if (!q && !issue) return { q, issue, rows: [] as AdminContentRow[] };
  const result = await adminRead<AdminContentSearch>(request, "/api/admin/content?"+new URLSearchParams({q,issue}));
  return { q, issue, rows:result?.rows ?? null };
}

export const meta: Route.MetaFunction = () => [{ title: `内容诊断 · ${SITE.name} 后台` }];

export default function Content({ loaderData }: Route.ComponentProps) {
  const { q, issue, rows } = loaderData;
  const { sp, formKey, filtering, search, setSearch } = useAdminFilters();
  const navigate = useNavigate();
  return (
    <AdminPage title="内容诊断" subtitle="按 ID、原文链接、原始或修正标题查找文章。也可直接筛选异常状态，在详情页修正、下架或重新提取。">
      <Form key={formKey} method="get" className="mb-5 flex max-w-2xl gap-2">
        {issue && <input type="hidden" name="issue" value={issue}/>}
        <Input name="q" maxLength={1000} onChange={event=>setSearch(event.target.value)} disabled={filtering} defaultValue={sp.get("q") ?? ""} placeholder="内容 ID、URL 或标题关键词" aria-label="搜索内容" autoFocus />
        <Button type="submit" tone="primary" busy={filtering}>查找</Button>
      </Form>
      <div className="mb-4"><FilterChips param="issue" search={search} options={[
        {value:"",label:"全部状态"},{value:"failed",label:"处理失败"},{value:"unconfirmed",label:"正文待确认"},{value:"withdrawn",label:"已下架"}
      ]}/></div>
      {!rows ? <LoadFailure/> : (q || issue) && (
        <Card pad={false} title={q?<span className="line-clamp-2" title={q}>“{q}” 的结果</span>:"最近收录"} right={<span>{rows.length === 50 ? "仅显示最近 50 条" : `${rows.length} 条`}</span>}>
          <DataTable
            rows={rows}
            rowKey={(r) => r.id}
            onRowClick={(r) => navigate(`/admin/content/${r.id}`)}
            empty="没有找到。可尝试原文链接、原始标题或修正后的标题片段。"
            columns={[
              {
                key: "t",
                label: "标题",
                render: (r) => (
                  <div className="min-w-40">
                    <Link to={`/admin/content/${r.id}`} className="font-medium text-ink hover:text-accent" onClick={(e) => e.stopPropagation()}>{r.title}</Link>
                    <div className="font-mono text-[11.5px] text-ink-4">{r.id}</div>
                  </div>
                ),
              },
              { key: "src", label: "信源", render: (r) => <span>{r.source}</span> },
              {
                key: "st",
                label: "状态",
                render: (r) => (
                  <span className="flex flex-wrap gap-1">
                    {r.visibility && <Badge tone={r.visibility === "public" ? "muted" : "warn"}>{VISIBILITY_LABEL[r.visibility] ?? r.visibility}</Badge>}
                    {r.body_status==="unconfirmed" && <Badge tone="warn">正文待确认</Badge>}
                    {(!r.visibility || r.processing_state==="failed") && <Badge>{PROCESSING_LABEL[r.processing_state] ?? r.processing_state}</Badge>}
                  </span>
                ),
              },
              { key: "d", label: "发现", render: (r) => <Time at={r.discovered_at} /> },
            ]}
          />
        </Card>
      )}
      {!q && !issue && <Empty>输入 ID、链接或标题开始查找，也可选择上方的异常状态。</Empty>}
    </AdminPage>
  );
}
