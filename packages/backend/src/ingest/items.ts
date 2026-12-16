// External collection reports (POST /api/ingest/items). Same identity rules and timeline
// rule as every other entrance: old or future-dated items and explicit backfill never count as
// today's news and are never pushed. Unknown sources are created isolated, awaiting an operator.
import { sql } from "../db.ts";
import { tryUpsertMaterial } from "../content/materials.ts";
import { queuePublished } from "../jobs/content.ts";
import { readPublicationDate } from "../sources/dates.ts";
import { normalizeUrl } from "../lib/url.ts";

export const MAX_ITEMS = 50;

export class IngestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface ItemIn {
  title?: unknown;
  url?: unknown;
  publishedAt?: unknown;
  author?: unknown;
  raw?: { _agidawn?: { backfill?: boolean; baseline?: boolean } } & Record<string, unknown>;
}

export async function ingestItems(body: { sourceId?: unknown; sourceName?: unknown; items?: unknown }): Promise<{ ok: true; created: number }> {
  const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim().slice(0,120) : "";
  const items = Array.isArray(body.items) ? (body.items as ItemIn[]) : [];
  if (!sourceId || !items.length) throw new IngestError(400, "sourceId and items[] required");
  if (items.length > MAX_ITEMS) throw new IngestError(413, `items[] exceeds max ${MAX_ITEMS} per request`);

  await sql`
    INSERT INTO sources (id, name, kind, config, tier, participation_mode, interval_minutes, enabled, health, tags)
    VALUES (${sourceId}, ${typeof body.sourceName === "string" && body.sourceName.trim() ? body.sourceName.trim().slice(0, 200) : sourceId},
            'external', '{}'::jsonb, 'T2', 'isolated', 1440, true, 'ok', ${["ingest:auto-created"]})
    ON CONFLICT (id) DO NOTHING`;
  if (!(await sql`SELECT 1 FROM sources WHERE id=${sourceId} AND enabled`).length) throw new IngestError(409, "source paused");

  const seen = new Set<string>();
  let created = 0;
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const title = typeof it.title === "string" ? it.title.trim() : "";
    const rawUrl = typeof it.url === "string" ? it.url.trim() : "";
    if (!title || !rawUrl) continue;
    const url = normalizeUrl(rawUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const publication = readPublicationDate(typeof it.publishedAt === "string" ? it.publishedAt : null, "+00:00");
    const flags = it.raw?._agidawn ?? {};
    const res = await sql.begin(async tx => {
      const result = await tryUpsertMaterial({
        sourceId,
        // Normalize only for deduplication. Ownership needs the reported origin (including www and
        // scheme), and tryUpsertMaterial already applies the common normalized identity rule.
        url: rawUrl,
        title,
        author: typeof it.author === "string" ? it.author.slice(0, 200) : null,
        ...publication,
        raw: it.raw ?? null,
        via: "ingest",
        backfill: flags.backfill ? "reported-backfill" : flags.baseline ? "reported-baseline" : null,
      }, tx);
      // A pause can commit while a slow insert waits. Roll back this item and its publication,
      // or hold the enabled row through enqueue and commit for an accepted item.
      const [active] = await tx`SELECT 1 FROM sources WHERE id=${sourceId} AND enabled FOR SHARE`;
      if (!active) throw new IngestError(409, "source paused");
      if (result && (result.created || result.revised || result.processingNeeded)) await queuePublished(tx, result.articleId);
      return result;
    });
    if (res?.created) created += 1;
  }
  await sql.begin(async tx => {
    const [active] = await tx`UPDATE sources SET last_fetch_at=now(), last_ok_at=now()
      WHERE id=${sourceId} AND enabled RETURNING id`;
    if (!active) throw new IngestError(409, "source paused");
    await tx`INSERT INTO ingest_events (client, kind, status, summary)
      VALUES ('ingest-items', 'items', 'ok', ${tx.json({ sourceId, received: items.length, created })})`;
  });
  return { ok: true, created };
}
