// Operator settings: about-page QR codes (replaced without a release), notification targets
// (switching a group on records enabled_at so older content is never back-filled) and per-service
// request budgets (the circuit breaker paid calls check before sending).
import type { AdminBudget, AdminSettings, BeforeJson } from "@agidawn/contracts/admin";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { sha256 } from "../lib/ids.ts";
import { loadContact, type ContactSettings } from "../site/contact.ts";
import { z } from "zod";
import { audit, Conflict } from "../audit.ts";

const MAX_QR_BYTES = 2 * 1024 * 1024;

export async function replaceContactQr(input: { slot: keyof ContactSettings; data: Buffer }, actor: string) {
  if (input.slot !== "wechatQr" && input.slot !== "feishuQr") throw new Error("unknown slot");
  if (input.data.length > MAX_QR_BYTES) throw new Error("二维码图片最大 2MB");
  const meta = await sharp(input.data).metadata().catch(() => null);
  if (!meta || !["png", "jpeg", "webp"].includes(meta.format ?? "")) throw new Error("需要 PNG、JPG 或 WebP 图片");
  if ((meta.width ?? 0) < 120 || (meta.height ?? 0) < 120) throw new Error("图片太小，二维码可能扫不出来");
  const ext = meta.format === "jpeg" ? "jpg" : meta.format!;
  const name = `qr-${input.slot === "wechatQr" ? "wechat" : "feishu"}-${sha256(input.data).slice(0, 8)}.${ext}`;
  const dir = path.join(config.dataDir, "uploads");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), input.data);
  const before = await loadContact();
  const next = { ...before, [input.slot]: `/contact/${name}` };
  await sql`INSERT INTO settings (key, value, updated_by) VALUES ('contact_qr', ${sql.json(next)}, ${actor})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
  await audit(actor, "settings.contact_qr", "settings:contact_qr", null, { [input.slot]: before[input.slot] }, { [input.slot]: next[input.slot] });
  return next;
}

/** The settings page: contact QR codes, content push targets and paid-service budgets. */
export async function settingsOverview(): Promise<BeforeJson<AdminSettings>> {
  const [contact, budgets] = await Promise.all([loadContact(), listBudgets()]);
  return { contact, budgets };
}

export async function listBudgets(): Promise<BeforeJson<AdminBudget>[]> {
  return sql<BeforeJson<AdminBudget>[]>`
    SELECT b.service, b.per_minute, b.per_hour, b.per_day, b.note, b.updated_at,
           (SELECT count(*)::int FROM receipt_attempts a WHERE a.service = b.service AND a.origin = 'live' AND a.started_at > now() - interval '1 day') AS used_day,
           (SELECT count(*)::int FROM receipt_attempts a WHERE a.service = b.service AND a.origin = 'live' AND a.started_at > now() - interval '1 hour') AS used_hour
    FROM budgets b ORDER BY b.service`;
}

const limit = z.number().int().min(0).max(2147483647);
const budgetUpdate = z.object({
  version: z.iso.datetime(), perMinute: limit, perHour: limit, perDay: limit,
  reason: z.string().trim().min(1).max(2000),
}).strict();

export async function updateBudget(service: string, raw: unknown, actor: string) {
  const input = budgetUpdate.parse(raw);
  return sql.begin(async tx => {
    const [before] = await tx`SELECT per_minute, per_hour, per_day, updated_at FROM budgets
      WHERE service = ${service} FOR UPDATE`;
    if (!before || before.updated_at.toISOString() !== input.version) {
      throw new Conflict("预算已变化，请关闭对话框并重新载入核对");
    }
    const [after] = await tx`UPDATE budgets SET per_minute = ${input.perMinute}, per_hour = ${input.perHour},
      per_day = ${input.perDay}, note = ${input.reason},
      updated_at = greatest(clock_timestamp(), updated_at + interval '1 millisecond')
      WHERE service = ${service} RETURNING service, per_minute, per_hour, per_day, updated_at`;
    await audit(actor, "budget.update", `budget:${service}`, input.reason, before, after, { db: tx });
    return after;
  });
}
