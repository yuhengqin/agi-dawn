import { Link, Outlet, isRouteErrorResponse, useLocation, useOutletContext, useRouteError } from "react-router";
import { AdminPage } from "../../features/admin/ui";
import { LoadFailure } from "../../features/admin/draft";

export default function AdminContent() {
  return <Outlet context={useOutletContext()} />;
}

export function ErrorBoundary() {
  const error = useRouteError();
  const { pathname } = useLocation();
  const missing = isRouteErrorResponse(error) && error.status === 404;
  const section = pathname.split("/").slice(0,3).join("/");
  return <AdminPage title={missing ? "未找到这条记录" : "后台页面加载失败"}>
    <LoadFailure>{missing ? "记录可能已移除，请返回列表核对。" : "当前地址和筛选条件已保留，可重试或回到列表。"}</LoadFailure>
    <Link className="text-accent underline" to={section}>返回本栏目</Link>
  </AdminPage>;
}
