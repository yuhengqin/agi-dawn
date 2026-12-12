// Shared admin vocabulary.
export const PROCESSING_LABEL: Record<string, string> = { new: "待处理", analyzed: "已处理", skipped: "已跳过", failed: "处理失败", blocked: "处理受阻" };
export const BODY_LABEL: Record<string, string> = { pending: "待提取", ok: "已提取", unconfirmed: "待确认", none: "未取得正文" };
export const RUN_LABEL: Record<string, string> = { ok: "成功", failed: "失败", error: "出错", skipped: "已跳过", running: "运行中" };
export const RECEIPT_LABEL: Record<string, string> = { pending: "等待结果", received: "已收到结果", completed: "已完成", failed: "失败", unknown: "结果未知" };
export const KIND_LABEL: Record<string, string> = { rss: "RSS", web_list: "网页列表", json_list: "JSON", x_search: "X", mp_account: "公众号", external: "外部上报" };
export const MODE_LABEL: Record<string, string> = { editorial: "公开文章来源", hot_signal: "内部信号", isolated: "隔离采集" };
export const HEALTH_LABEL: Record<string, string> = { ok: "正常", degraded: "不稳定", failing: "失败", paused: "已暂停", unknown: "未检查" };
export const VISIBILITY_LABEL: Record<string, string> = { public: "公开", "summary-only": "仅摘要", withdrawn: "已下架" };
export const FEEDBACK_STATUS: Record<string, string> = { new: "新反馈", triaged: "处理中", replied: "已回复", resolved: "已解决", spam: "垃圾信息" };
export const TIER_LABEL: Record<string, string> = { T1: "T1", T1_5: "T1.5", T2: "T2", EXCLUDE_MP: "排除公众号" };
