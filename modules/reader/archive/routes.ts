import type { ServerModule } from "@agidawn/backend/modules";
import { canReadArticleBody } from "@agidawn/backend/publication/access";
import { sql } from "@agidawn/backend/db";
import { enqueueOn } from "@agidawn/backend/jobs/queue";
import { withOutline } from "@agidawn/backend/content/outline";
import { missing, requireArticle } from "../state.ts";
import { readPosition, savePosition } from "../positions.ts";
import { archiveQueue } from "./capture.ts";
import { listSnapshots, readSnapshot } from "./snapshots.ts";
import { assetFile, currentSnapshotMatches, snapshotBody } from "./assets.ts";
import { exportSnapshot } from "./export.ts";
import { mediaCandidates, fetchMedia, streamMedia, MediaRangeError, MediaStreamRequired } from "./media.ts";

export async function privateSnapshot(id: string) {
  const snapshot = await readSnapshot(id);
  if (!snapshot) throw missing();
  const resources =
    await sql`SELECT original_url,status,error FROM reader_snapshot_assets WHERE snapshot_id=${id} ORDER BY asset_key`;
  const outlined = withOutline(snapshot.bodyHtml);
  return {
    ...snapshot,
    resources,
    bodyHtml: await snapshotBody({ ...snapshot, bodyHtml: outlined.html }, true),
    outline: outlined.outline,
  };
}

export const archiveRoutes: NonNullable<ServerModule["http"]> = (app, { adminHandler, sendFile }) => {
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  app.get(
    "/api/admin/reader/articles/:id/snapshots",
    adminHandler(async (req) => {
      await requireArticle(id(req));
      return { items: await listSnapshots(id(req)) };
    }),
  );
  app.get(
    "/api/admin/reader/snapshots/:snapshotId/export.zip",
    adminHandler(async (req, reply) => {
      const bundle = await exportSnapshot((req.params as { snapshotId: string }).snapshotId);
      return reply
        .header("Content-Disposition", `attachment; filename="${bundle.filename}"`)
        .type("application/zip")
        .send(bundle.stream);
    }),
  );
  app.get(
    "/api/admin/reader/snapshots/:snapshotId",
    adminHandler(async (req) => {
      return privateSnapshot((req.params as { snapshotId: string }).snapshotId);
    }),
  );
  app.get(
    "/api/admin/reader/snapshots/:snapshotId/position",
    adminHandler(async (req) => readPosition((req.params as { snapshotId: string }).snapshotId)),
  );
  app.put(
    "/api/admin/reader/snapshots/:snapshotId/position",
    adminHandler(async (req) => savePosition((req.params as { snapshotId: string }).snapshotId, req.body)),
  );
  const sendAsset = async (req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => {
    const { snapshotId, assetKey } = req.params as { snapshotId: string; assetKey: string };
    const [asset] = await sql`SELECT a.* FROM reader_snapshot_assets sa JOIN reader_assets a ON a.hash=sa.asset_hash
      JOIN reader_snapshots r ON r.id=sa.snapshot_id JOIN articles art ON art.id=r.article_id
      WHERE art.deleted_at IS NULL AND sa.snapshot_id=${snapshotId} AND sa.asset_key=${assetKey} AND sa.status='ready'`;
    if (!asset) return reply.code(404).header("Cache-Control", "no-store").send({ error: "not_found" });
    return sendFile(req, reply, assetFile(asset.path), { type: asset.mime, cacheControl: "no-store", cache: false });
  };
  app.get(
    "/api/admin/reader/snapshots/:snapshotId/assets/:assetKey",
    adminHandler(async (req, reply) => sendAsset(req, reply)),
  );
  app.get("/api/reader/articles/:articleId/assets/:snapshotId/:assetKey", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const { articleId, snapshotId } = req.params as { articleId: string; snapshotId: string };
    const snapshot = await readSnapshot(snapshotId);
    if (!snapshot || !(await canReadArticleBody(articleId)) || !(await currentSnapshotMatches(articleId, snapshot)))
      return reply.code(404).send({ error: "not_found" });
    return sendAsset(req, reply);
  });
  const sendMedia = async (
    req: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply,
    privateRead = false,
  ) => {
    reply.header("Cache-Control", "no-store").header("X-Content-Type-Options", "nosniff");
    const { articleId, snapshotId, mediaKey } = req.params as {
      articleId?: string;
      snapshotId: string;
      mediaKey: string;
    };
    const snapshot = await readSnapshot(snapshotId);
    const allowed = async () =>
      !!snapshot &&
      (privateRead ||
        (!!articleId && (await canReadArticleBody(articleId)) && (await currentSnapshotMatches(articleId, snapshot))));
    if (!(await allowed())) return reply.code(404).send({ error: "not_found" });
    const item = mediaCandidates(snapshot!.bodyHtml).get(mediaKey);
    if (!item) return reply.code(404).send({ error: "not_found" });
    try {
      const full = async () => {
        const media = await streamMedia(item, allowed);
        if (!(await allowed())) {
          media.body.destroy();
          return reply.code(404).send({ error: "not_found" });
        }
        if (media.total !== null) reply.header("Content-Length", media.total);
        return reply
          .header("Accept-Ranges", media.ranges ? "bytes" : "none")
          .type(media.mime)
          .send(media.body);
      };
      if (item.kind === "video" && !req.headers.range) return await full();
      let media;
      try {
        media = await fetchMedia(item, req.headers.range);
      } catch (error) {
        if (error instanceof MediaStreamRequired) return await full();
        throw error;
      }
      if (!(await allowed())) return reply.code(404).send({ error: "not_found" });
      if (media.contentRange) reply.header("Content-Range", media.contentRange);
      if (item.kind === "video") reply.header("Accept-Ranges", media.status === 206 ? "bytes" : "none");
      return reply.code(media.status).type(media.mime).send(media.body);
    } catch (error) {
      return reply
        .code(error instanceof MediaRangeError ? 416 : 502)
        .send({ error: error instanceof MediaRangeError ? "invalid_range" : "media_unavailable" });
    }
  };
  app.get("/api/reader/articles/:articleId/media/:snapshotId/:mediaKey", async (req, reply) => sendMedia(req, reply));
  app.get(
    "/api/admin/reader/snapshots/:snapshotId/media/:mediaKey",
    adminHandler(async (req, reply) => sendMedia(req, reply, true)),
  );
  app.post(
    "/api/admin/reader/snapshots/:snapshotId/retry",
    adminHandler(async (req) => {
      const snapshotId = (req.params as { snapshotId: string }).snapshotId;
      const snapshot = await readSnapshot(snapshotId);
      if (!snapshot) throw missing();
      return sql.begin(async (tx) => {
        const [current] = await tx`SELECT status FROM reader_snapshots WHERE id=${snapshotId} FOR UPDATE`;
        if (!current) throw missing();
        if (current.status === "complete") return { queued: false };
        await tx`UPDATE reader_snapshots SET status='pending',attempts=0 WHERE id=${snapshotId}`;
        await tx`UPDATE reader_snapshot_assets SET status='pending',error=NULL WHERE snapshot_id=${snapshotId} AND status='failed'`;
        await enqueueOn(archiveQueue, { snapshotId }, { singletonKey: snapshotId }, tx);
        return { queued: true };
      });
    }),
  );
};
