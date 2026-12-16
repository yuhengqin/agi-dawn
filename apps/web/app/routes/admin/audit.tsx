import { SITE } from "@agidawn/site";
import { Form, Link } from "react-router";
import type { Route } from "./+types/audit";
import type { AdminAudit, AdminAuditRow } from "@agidawn/contracts/admin";
import { adminRead } from "../../lib/admin.server";
import { LoadFailure } from "../../features/admin/draft";
import { VISIBILITY_LABEL, FEEDBACK_STATUS, MODE_LABEL, KIND_LABEL } from "../../features/admin/labels";
import { bj } from "../../features/admin/format";
import { AdminPage, Button, Card, DataTable, Input, Json, Pager, useAdminFilters } from "../../features/admin/ui";


export async function loader({ request }: Route.LoaderArgs) {
  return adminRead<AdminAudit>(request, `/api/admin/audit${new URL(request.url).search}`);
}

export const meta: Route.MetaFunction = () => [{ title: `审计记录 · ${SITE.name} 后台` }];

const actions: Record<string,string> = {
  "source.create":"新建信源","source.fetch":"手动采集","source.update":"修改信源","content.override":"修正内容",
  "content.visibility":"更改公开状态","content.rerun":"重新提取正文","content.seo":"更改索引设置",
  "content.trash":"删除文章","content.restore":"恢复文章","content.purge":"永久删除文章",
  "processing.requeue":"重试失败文章","auth.login":"管理员登录","receipt.release":"放行回执","budget.update":"调整请求上限",
  "settings.contact_qr":"更新二维码","feedback.update":"处理反馈","feedback.erase":"删除反馈资料","feedback.ban":"封禁反馈来源",
  "feedback.unban":"解除封禁","category.add":"新增分类","category.rename":"重命名分类","topic.add":"新增主题","topic.update":"编辑主题",
  "reader.state":"更新阅读状态","reader.note":"保存整篇笔记","reader.annotation.create":"新增划线","reader.annotation.update":"修改划线",
  "reader.annotation.delete":"删除划线","reader.view.add":"新增常用视图","reader.view.update":"编辑常用视图","reader.view.delete":"删除常用视图",
};
const objects:Record<string,string>={source:"信源",article:"私人文章",content:"内容",feedback:"反馈",failure:"失败分组",budget:"请求上限",receipt:"回执",category:"分类",topic:"主题","reader-view":"常用视图","feedback-source":"反馈来源"};
const fields:Record<string,string>={title:"标题",summary:"摘要",category:"分类",tags:"标签",name:"名称",config:"采集配置",kind:"采集方式",enabled:"启用",participation_mode:"参与方式",site_fulltext:"站内全文",interval_minutes:"采集间隔",tier:"等级",visibility:"公开状态",status:"状态",starred:"收藏",version:"版本",per_minute:"每分钟",per_hour:"每小时",per_day:"每天",requeued:"重置篇数",queued:"新建任务",note:"备注",billed:"计费",method:"登录方式",definition:"说明"};
function changes(row:AdminAuditRow) {
  const before = (row.before ?? {}) as Record<string,unknown>, after = (row.after ?? {}) as Record<string,unknown>;
  const labels: Record<string,Record<string,string>> = {visibility:VISIBILITY_LABEL,status:FEEDBACK_STATUS,kind:KIND_LABEL,participation_mode:MODE_LABEL};
  function present(key:string,value:unknown) {
    if(value===null||value===undefined)return "—";
    if(typeof value==="boolean")return value?"是":"否";
    const text = String(value);
    return labels[key]?.[text] ?? (text.length>28?text.slice(0,28)+"…":text);
  }
  return Object.keys(fields).filter(key=>JSON.stringify(before[key])!==JSON.stringify(after[key])).map(key=>{
    if(key==="note" || key==="config" || key==="summary")return fields[key]+"已更改";
    return fields[key]+" "+(key in before ? present(key,before[key])+" → " : "")+present(key,after[key]);
  }).join(" · ");
}

function subjectLink({subject,action}: AdminAuditRow) {
  if (!subject) return null;
  const [kind, id] = [subject.slice(0, subject.indexOf(":")), subject.slice(subject.indexOf(":") + 1)];
  const label = objects[kind] ? objects[kind]+" · "+id : subject;
  if (kind === "content" && action !== "content.trash" && action !== "content.purge")
    return <Link className="text-accent" to={`/admin/content/${id}`}>{label}</Link>;
  if (kind === "source") return <Link className="text-accent" to={`/admin/sources/${encodeURIComponent(id)}`}>{label}</Link>;
  return <span className="font-mono text-[12px]">{label}</span>;
}

export default function Audit({ loaderData }: Route.ComponentProps) {
  const { sp, formKey, filtering } = useAdminFilters();
  return (
    <AdminPage title="审计记录" subtitle="查看人工操作和回收站自动清理的时间、对象与原因。">
      <Form key={formKey} method="get" className="mb-4 flex max-w-3xl items-center gap-2">
        <Input name="action" disabled={filtering} defaultValue={sp.get("action") ?? ""} placeholder="操作前缀，例如 content. 或 source." aria-label="按操作筛选" />
        <Input name="subject" disabled={filtering} defaultValue={sp.get("subject") ?? ""} placeholder="对象，例如 source:openai-blog" aria-label="按对象筛选" />
        <Button type="submit" tone="primary" busy={filtering}>筛选</Button>
        <Link className="shrink-0 px-2 text-sm text-accent underline" to="/admin/audit">清空</Link>
      </Form>
      {(sp.get("action") || sp.get("subject")) && <p className="mb-3 break-words text-sm text-ink-3">当前筛选　{[sp.get("action") && "操作前缀："+sp.get("action"), sp.get("subject") && "对象："+sp.get("subject")].filter(Boolean).join(" · ")}</p>}
      {!loaderData ? <LoadFailure/> : <><Card pad={false}>
        <DataTable
          rows={loaderData.rows}
          rowKey={(r) => r.id}
          empty="没有记录"
          columns={[
            { key: "t", label: "时间", render: (r) => <span className="num [overflow-wrap:normal]">{bj(r.created_at, true)}</span> },
            { key: "a", label: "操作与对象", render: (r) => <><strong>{actions[r.action]??r.action}</strong><div>{subjectLink(r)}</div></> },
            { key: "who", label: "操作人", render: (r) => r.actor },
            { key: "r", label: "变化与原因", className:"w-1/2", render: (r) => <>
              <div>{changes(r)}</div>
              <div className="text-ink-3">{r.reason}</div>
              <div className="mt-1 [&_pre]:whitespace-pre-wrap"><Json value={r} label="原始记录"/></div>
            </> },
          ]}
        />
      </Card>
      <Pager page={loaderData.page} hasMore={loaderData.rows.length === 100} /></>}
    </AdminPage>
  );
}
