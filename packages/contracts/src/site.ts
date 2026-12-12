// Public reading payloads contain no owner state, notes or archive history.
export interface BodyIssue {
  kind:"missing-figure"|"missing-formula"|"truncated-body"|"unsupported-embed";
  message:string;
}
export interface ReaderBodyState {
  status:"pending"|"ready"|"partial"|"unavailable"|"not-permitted";
  bodyRevision:number|null;refreshPending:boolean;issues:BodyIssue[];
}
export interface ReaderItemSummary {
  id:string;title:string;summary:string|null;source:{id:string;name:string};author:string|null;links:{original:string};
  publishedAt:string|null;discoveredAt:string;timelineAt:string;category:string|null;tags:string[];bodyState:ReaderBodyState;
  engagement:ArticleCounts;
  metadataTranslation?:ReaderMetadataTranslation|null;
  matches?:ReaderMatch[];
  readingMinutes?:number|null;
  summaryTruncated?:boolean;
}
export interface ReaderMatch {field:'title'|'summary'|'source'|'topic'|'body';language:'original'|'translation';snippet:string}
export interface ReaderMetadataTranslation {title:string;summary:string|null}
export interface ArticleCounts {views:number;likes:number}
export interface ArticleEngagement extends ArticleCounts {id:string;liked:boolean}
export interface OutlineEntry {id:string;text:string;level:number}
/** Zero-based document order before reader controls are added. */
export const parallelBlocks='p,h1,h2,h3,h4,h5,h6,li,dt,dd,blockquote,figcaption,caption,td,th';
export interface ParallelText {block:number;original:string}
export interface ReaderArticleBody {
  html:string;outline:OutlineEntry[];
  parallel?:ParallelText[];
  /** Stored representation, independent of the prose language. */
  language:'original'|'translation';
  /** Chinese prose is recognized locally; null means no supported language was identified. */
  contentLanguage:'zh'|null;
  complete:boolean;readingMinutes:number|null;
}
export interface ReferenceArticle {
  id:string;title:string;source:string;publishedAt:string|null;discoveredAt:string;
}
export interface RelatedArticle extends ReferenceArticle {
  readingMinutes:number|null;
  /** Only neighbours within the same group can trade places for a signed-in reader. */
  rankGroup:number;
}
export interface ArticleReferences {
  outgoing:ReferenceArticle[];incoming:ReferenceArticle[];
  /** Occurrence key to zero-based a[href] in the rendered body. Unpaired links have no position. */
  positions:Record<string,number>;
}
export interface ReferenceContext {key:string;before:string;anchor:string;after:string;fragment:string;card?:boolean}
export interface ReferenceEvidence {source:ReferenceArticle;target:ReferenceArticle;contexts:ReferenceContext[]}
export type Discussion=
  | {kind:'shared';article:ReferenceArticle;target:ReferenceArticle;here:ReferenceContext;there:ReferenceContext}
  | {kind:'mention';article:ReferenceArticle;before:string;title:string;after:string};
export interface ReaderItemDetail extends ReaderItemSummary {
  body:ReaderArticleBody|null;intro:string|null;topics:TopicLink[];related:RelatedArticle[];references:ArticleReferences;
}
export const READER_PAGE_SIZES=[25,50,100] as const;
export interface ReaderListQuery {sourceId?:string;category?:string;topic?:string;from?:string;to?:string;q?:string;page?:number;limit?:number}
// Topic alternatives apply the other article filters, independently of the selected topic and page.
export const READER_TOPIC_FILTERS=['sourceId','category','from','to','q'] as const;
export type ReaderTopicQuery=Pick<ReaderListQuery,(typeof READER_TOPIC_FILTERS)[number]>;
export interface ReaderTopicCount extends TopicLink {total:number}
export interface ReaderListPage {
  items:ReaderItemSummary[];total:number;page:number;limit:number;pageCount:number;
  /** Search results include alternatives under the other filters, before topic selection and pagination. */
  topics?:ReaderTopicCount[];
}
export interface SiteMeta {changelogVersion:string}
export interface ChangelogRelease {date:string;time:string;kind:"更新"|"优化"|"公告"|"下线";title:string;body:string[];urgent?:true;feature?:unknown}
export interface ChangelogResponse {latestVersion:string;releases:ChangelogRelease[]}
export interface SiteContact {wechatQr:string|null;feishuQr:string|null}
export interface SiteStats {items:number;sources:number}
export type TopicGroupKey="company"|"field"|"genre";
export interface TopicGroup {key:TopicGroupKey;name:string;blurb:string}
export interface TopicLink {slug:string;name:string}
export interface Brand {src:string|null;monogram:string;raster:boolean}
export interface TopicSummary extends TopicLink {
  group:TopicGroupKey;definition:string;brand:Brand|null;total:number;recent:number;indexable:boolean;latest:{title:string;at:string}|null;
}
export interface TopicsResponse {groups:TopicGroup[];topics:TopicSummary[]}
