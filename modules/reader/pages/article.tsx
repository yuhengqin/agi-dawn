import { useState } from "react";
import { SITE } from "@agidawn/site";
import { fullDateTime } from "../../../apps/web/app/lib/format.ts";
import { Link, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { adminGet } from "../../../apps/web/app/lib/admin.server.ts";
import OwnerTools from "../components/OwnerTools.tsx";
import type {
  SnapshotSummary,
  PersonalReading,
  SnapshotView,
  ClassifiedArticle,
  LibraryFilters,
} from "../contracts.ts";
import SnapshotReading from "../components/SnapshotReading.tsx";
import ClassificationForm from "../components/ClassificationForm.tsx";
import ResearchSource from "../components/ResearchSource.tsx";
import VersionComparison from "../components/VersionComparison.tsx";
import { librarySearch, withLibrarySearch } from "../library-navigation.ts";
export const headers = () => ({ "Cache-Control": "no-store" });
export const meta = () => [{ title: `私人文章 · ${SITE.name} 后台` }];
export const shouldRevalidate = () => true;
export async function loader({ request, params }: LoaderFunctionArgs) {
  const path = "/api/admin/reader/articles/" + encodeURIComponent(params.id!);
  const [article, versions, categories, topics] = await Promise.all([
    adminGet<PersonalReading & { article: ClassifiedArticle; currentSnapshot: SnapshotView | null }>(request, path),
    adminGet<{ items: SnapshotSummary[] }>(request, path + "/snapshots"),
    adminGet<{ items: LibraryFilters["categories"] }>(request, "/api/site/categories"),
    adminGet<{ topics: LibraryFilters["topics"] }>(request, "/api/site/topics"),
  ]);
  return { ...article, versions: versions.items, categories: categories.items, topics: topics.topics };
}
export default function ArticlePage() {
  const [classificationDirty, setClassificationDirty] = useState(false);
  const data = useLoaderData<typeof loader>(),
    [params] = useSearchParams(),
    from = librarySearch(params.get("library") ?? "");
  return (
    <section className="private-reading-page mx-auto break-words px-5 py-8">
      <Link to={"/admin/reader" + from} className="text-accent">
        私人书库
      </Link>
      <h1 className="mt-5 text-2xl font-semibold">{data.article.title}</h1>
      <div className="mt-3 flex flex-wrap gap-5">
        <Link className="text-accent" to={"/items/" + data.article.id}>
          公开文章页
        </Link>
        <a className="text-accent" href="#private-notes">
          笔记与收藏
        </a>
        <a className="text-accent" href="#versions">
          历史版本
        </a>
        <Link className="text-accent" to={'/admin/reader/research?article='+encodeURIComponent(data.article.id)}>查找关联文章</Link>
      </div>
      <ResearchSource articleId={data.article.id}/>
      {data.currentSnapshot ? (
        <SnapshotReading libraryReturnSearch={from} key={data.currentSnapshot.id} snapshot={data.currentSnapshot} />
      ) : (
        <p className="my-6 text-ink-3">
          当前正文尚未取得或尚未保存为匹配版本。可在
          <Link className="text-accent underline" to={"/admin/content/" + data.article.id}>
            内容诊断
          </Link>
          查看原因或重新提取。
        </p>
      )}
      <div id="private-notes">
        <OwnerTools
          key={data.article.id}
          initial={{ state: data.state, note: data.note }}
          classificationDirty={classificationDirty}
          articleId={data.article.id}
          libraryReturnSearch={from}
        />
      </div>
      <ClassificationForm
        onDirtyChange={setClassificationDirty}
        key={data.article.id}
        article={data.article}
        categories={data.categories}
        topics={data.topics}
      />
      <VersionComparison key={data.article.id+':'+data.versions[0]?.id} versions={data.versions} articleId={data.article.id} library={from}/>
      <ol className="divide-y divide-line">
        {data.versions.map((snapshot) => (
          <li key={snapshot.id} className="py-4">
            <Link className="text-accent" to={withLibrarySearch("/admin/reader/snapshots/" + snapshot.id, from)}>
              {snapshot.title} · 正文修订 {snapshot.bodyRevision}
            </Link>
            <p className="mt-1 text-sm text-ink-3">
              <time dateTime={snapshot.createdAt} title={snapshot.createdAt}>
                {fullDateTime(snapshot.createdAt)}
              </time>{" "}
              · {{ pending: "资源待保存", partial: "不完整", complete: "已完整保存" }[snapshot.status]}
            </p>
          </li>
        ))}
      </ol>
      {!data.versions.length && <p className="mt-4 text-ink-3">尚无正文快照。</p>}
    </section>
  );
}
