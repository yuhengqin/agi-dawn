import { Link, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { SITE } from "@agidawn/site";
import { adminGet } from "../../../apps/web/app/lib/admin.server.ts";
import type { SnapshotView } from "../contracts.ts";
import SnapshotReading from "../components/SnapshotReading.tsx";
import OwnerTools from "../components/OwnerTools.tsx";
import { librarySearch, withLibrarySearch } from "../library-navigation.ts";
export const headers = () => ({ "Cache-Control": "no-store" });
export const meta = () => [{ title: `已保存的原文 · ${SITE.name} 后台` }];
export const shouldRevalidate = () => true;
export async function loader({ request, params }: LoaderFunctionArgs) {
  return adminGet<SnapshotView>(request, "/api/admin/reader/snapshots/" + encodeURIComponent(params.snapshotId!));
}
export default function SnapshotPage() {
  const snapshot = useLoaderData<typeof loader>(),
    [params] = useSearchParams(),
    from = librarySearch(params.get("library") ?? "");
  return (
    <section className="private-reading-page mx-auto break-words px-5 py-8">
      <Link className="text-accent" to={withLibrarySearch("/admin/reader/articles/" + snapshot.articleId, from)}>
        查看当前文章
      </Link>
      <h1 className="mt-5 text-2xl font-semibold">{snapshot.title}</h1>
      <SnapshotReading libraryReturnSearch={from} key={snapshot.id} snapshot={snapshot} />
      <OwnerTools key={snapshot.articleId} articleId={snapshot.articleId} libraryReturnSearch={from} />
    </section>
  );
}
