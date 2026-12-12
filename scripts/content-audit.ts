import { installModules } from "@agidawn/backend/modules";
import { blocks, localClues, translationClues } from "./content-audit-blocks.ts";

export function safeJson(value: unknown) {
  return JSON.stringify(value, null, 2).replace(/[<>&\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,
    char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

export async function audit(args: string[]) {
  const { AuditError, auditOptions, readSample } = await import("./content-audit-sample.ts");
  const options = auditOptions(args);
  const { index, detail } = await readSample(options);
  if (!detail) return index;
  const { original: source, translated: target, ...info } = detail;
  const original = blocks(source, detail.url);
  const translated = target && detail.reviewTranslation ? blocks(target, detail.url) : null;
  const compare = !!(options.site || options.reference);
  const comparison = compare ? await (await import("./content-audit-pages.ts")).comparePages(detail, options)
    : { status: "unknown", reason: "no-reference" };
  // Don't hold a database transaction open during browser work. Recheck live permission and identity.
  if (compare) {
    const current = (await readSample(options)).detail;
    if (JSON.stringify(current) !== JSON.stringify(detail)) throw new AuditError("对照期间版本或许可改变，请重新抽样。");
  }
  return { week: index.week, ...info, local: localClues(original), original, translated,
    translationCheck: translated ? translationClues(original, translated) : null, comparison };
}

async function main() {
  // Driver initialization can throw with the raw connection string. Never print that exception.
  const { closeDb } = await import("@agidawn/backend/db");
  const { SERVER_MODULES } = await import("@agidawn/site/modules/server");
  const { AuditError } = await import("./content-audit-sample.ts");
  installModules(SERVER_MODULES);
  try {
    const result = await audit(process.argv.slice(2));
    console.log(safeJson(result));
    if ("comparison" in result && result.comparison.status === "unknown" && result.comparison.reason !== "no-reference") {
      process.exitCode = 2;
    }
  } catch (error) {
    if (!(error instanceof AuditError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  } finally { await closeDb(); }
}

if (import.meta.main) main().catch(() => {
  console.error("抽检未完成，请核对参数、127.0.0.1 数据库连接、权限与迁移版本。");
  process.exitCode = 1;
});
