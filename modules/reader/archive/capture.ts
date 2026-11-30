import { randomUUID } from "node:crypto";
import * as cheerio from "cheerio";
import type { Db } from "@agidawn/backend/db";
import { enqueueOn } from "@agidawn/backend/jobs/queue";
import { sha256 } from "@agidawn/backend/lib/ids";
import { defineQueue, materialRepresentationHash, type MaterialCapture } from "@agidawn/backend/modules";
import { archiveSnapshot } from "./assets.ts";

export const archiveQueue = defineQueue<{ snapshotId: string }>({
  name: "reader.archive",
  options: { policy: "short", retryLimit: 2, retryDelay: 60, expireInSeconds: 600 },
  worker: { localConcurrency: 4, pollingIntervalSeconds: 2 },
  async run(data) {
    for (const { snapshotId } of data) await archiveSnapshot(snapshotId);
  },
});

export async function captureSnapshot(capture: MaterialCapture, tx: Db): Promise<void> {
  const representationHash = materialRepresentationHash(capture);
  const [row] = await tx`INSERT INTO reader_snapshots (id,article_id,body_revision,representation_hash,data)
    VALUES (${randomUUID()},${capture.articleId},${capture.bodyRevision},${representationHash},${tx.json(capture as never)})
    ON CONFLICT (article_id,body_revision,representation_hash) DO NOTHING RETURNING id`;
  if (!row) return;
  const $ = cheerio.load(capture.bodyHtml, null, false);
  const urls = new Set($("img[src]").toArray().map(el => $(el).attr("src")!));
  for (const url of urls) {
    await tx`INSERT INTO reader_snapshot_assets (snapshot_id,asset_key,original_url)
      VALUES (${row.id},${sha256(url).slice(0, 32)},${url})`;
  }
  await enqueueOn(archiveQueue, { snapshotId: row.id }, { singletonKey: row.id }, tx);
}
