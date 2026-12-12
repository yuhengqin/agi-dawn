import { useState } from "react";
import { SITE } from "@agidawn/site";
import { Link, useLoaderData, useSearchParams, type LoaderFunctionArgs } from "react-router";
import { adminGet } from "../../../apps/web/app/lib/admin.server.ts";
import OwnerTools from "../components/OwnerTools.tsx";
import type {
  PersonalReading,
  SnapshotView,
  ClassifiedArticle,
  LibraryFilters,
} from "../contracts.ts";
import SnapshotReading from "../components/SnapshotReading.tsx";
import ClassificationForm from "../components/ClassificationForm.tsx";
import ResearchSource from "../components/ResearchSource.tsx";
import { librarySearch } from "../library-navigation.ts";
export const headers = () => ({ "Cache-Control": "no-store" });
export const meta = () => [{ title: `私人文章 · ${SITE.name} 后台` }];
export const shouldRevalidate = () => true;
export async function loader({ request, params }: LoaderFunctionArgs) {
  const path = "/api/admin/reader/articles/" + encodeURIComponent(params.id!);
  const [article, categories, topics] = await Promise.all([
    adminGet<PersonalReading & { article: ClassifiedArticle; currentSnapshot: SnapshotView | null }>(request, path),
    adminGet<{ items: LibraryFilters["categories"] }>(request, "/api/site/categories"),
    adminGet<{ topics: LibraryFilters["topics"] }>(request, "/api/site/topics"),
  ]);
  return { ...article, categories: categories.items, topics: topics.topics };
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
        <Link className="text-accent" to={'/admin/reader/research?article='+encodeURIComponent(data.article.id)}>查找关联文章</Link>
      </div>
      <ResearchSource articleId={data.article.id}/>
      {data.currentSnapshot ? (
        <SnapshotReading libraryReturnSearch={from} key={data.currentSnapshot.id} snapshot={data.currentSnapshot} />
      ) : (
        <p className="my-6 text-ink-3">
          当前正文暂不可用。可在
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
    </section>
  );
}
