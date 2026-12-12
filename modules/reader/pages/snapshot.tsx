import { Link, useLocation, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { SITE } from "@agidawn/site";
import { adminGet } from "../../../apps/web/app/lib/admin.server.ts";
import type { SnapshotView } from "../contracts.ts";
import SnapshotReading from "../components/SnapshotReading.tsx";
import OwnerTools from "../components/OwnerTools.tsx";
import { libraryReturn, librarySearch, withLibrarySearch } from "../library-navigation.ts";
export const headers = () => ({ "Cache-Control": "no-store" });
export const meta = () => [{ title: `已保存的原文 · ${SITE.name} 后台` }];
export const shouldRevalidate = () => true;
export async function loader({ request, params }: LoaderFunctionArgs) {
  return adminGet<SnapshotView>(request, "/api/admin/reader/snapshots/" + encodeURIComponent(params.snapshotId!));
}
export default function SnapshotPage() {
  const back = libraryReturn(useLocation().state);
  const snapshot = useLoaderData<typeof loader>(),
    [params] = useSearchParams(),
    from = librarySearch(params.get("library") ?? "");
  return (
    <section className="private-reading-page mx-auto break-words px-5 py-5">
      <Link state={back} className="text-accent" to={withLibrarySearch("/admin/reader/articles/" + snapshot.articleId, from)}>
        查看当前文章
      </Link>
      <a href="#private-tools" className="ml-5 text-sm text-accent">阅读状态、收藏与笔记</a>
      <Link state={back} className="ml-5 text-sm text-accent" to={withLibrarySearch("/admin/reader/articles/" + snapshot.articleId, from)+"#classification"}>分类与主题</Link>
      <h1 className="mt-3 text-2xl font-semibold">{snapshot.title}</h1>
      <SnapshotReading libraryReturnSearch={from} key={snapshot.id} snapshot={snapshot} />
      <OwnerTools key={snapshot.articleId} articleId={snapshot.articleId} libraryReturnSearch={from} />
    </section>
  );
}
