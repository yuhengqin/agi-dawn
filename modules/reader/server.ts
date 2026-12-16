import { Readable } from "node:stream";
import type { FastifyRequest } from "fastify";
import { defineServerModule } from "@agidawn/backend/modules";
import { patchState, saveBulkState, readArticles,readLibrary, readState, requireArticle } from "./state.ts";
import { readNote, writeNote } from "./notes.ts";
import { deletionPreview, listTrash, moveToTrash, restoreArticle, purgeTrash } from "./trash.ts";
import { createAnnotation, deleteAnnotation, listAnnotations, updateAnnotation } from "./annotations.ts";
import { archiveQueue, captureSnapshot } from "./archive/capture.ts";
import { archiveRoutes, privateSnapshot } from "./archive/routes.ts";
import { currentSnapshot } from "./archive/snapshots.ts";
import { publicationBody } from "./archive/assets.ts";
import { verifyReaderArchive } from "./archive/verify.ts";
import { readArticleClassification, saveArticleClassification, saveBulkClassification } from "./classification.ts";
import { SearchBusyError } from "@agidawn/backend/publication/pool";
import { listManagedTopics, addTopic, updateTopic } from "./topics.ts";
import { listViews, readView, addView, updateView, deleteView } from "./views.ts";
import { exportNote, exportNotes } from "./note-export.ts";
import {
  registerTranslation,
  captureTranslation,
  publicationTranslation,
  translatePending,
} from "./translation/index.ts";
import { publicationMetadata, translateMetadataPending } from "./translation/metadata.ts";
import { publicationSearch } from "./public-search.ts";
import { research } from "./research/search.ts";
import { readContext } from "./research/documents.ts";
import { answerResearch } from "./research/answer.ts";
import { LocalInferenceError } from "./research/local.ts";
import { indexResearch } from "./research/indexer.ts";
import { addQuestion, exportQuestion, listQuestions, readQuestion, researchHome, updateQuestion } from "./research/questions.ts";
import { readProgress, exportProgress } from "./research/progress.ts";

export default defineServerModule({
  name: "reader",
  on: {
    articleCreated: registerTranslation,
    articleMaterialStored: async (capture, tx) => {
      await captureSnapshot(capture, tx);
      await captureTranslation(capture, tx);
    },
  },
  publicationBody,
  publicationTranslation,
  publicationMetadata,
  publicationSearch,
  schedules: [
    { name: "reader.trash", cron: "* * * * *", missed: "once", run: purgeTrash },
    { name: "reader.research", cron: "* * * * *", run: indexResearch },
    {
      name: "reader.translate",
      cron: "*/5 * * * *",
      run: async () => ({
        metadata: await translateMetadataPending(Date.now(), 120_000),
        body: await translatePending(Date.now(), 120_000),
      }),
    },
  ],
  queues: [archiveQueue],
  backupDirectories: ["reader-archives/assets"],
  backupVerify: verifyReaderArchive,
  http(app, context) {
    // Both returned objects and explicit reply.send() downloads pass here before the first byte.
    const privateResponses = new WeakMap<FastifyRequest, () => Promise<boolean>>();
    const adminHandler: typeof context.adminHandler = handler => context.adminHandler(async (req, reply, admin, active) => {
      privateResponses.set(req, active);
      return handler(req, reply, admin, active);
    });
    app.addHook("onSend", async (req, reply, payload) => {
      const active = privateResponses.get(req);
      if (!active) return payload;
      privateResponses.delete(req);
      let authorized = false;
      try {
        authorized = await active();
      } finally {
        if (!authorized) {
          if (payload instanceof Readable) payload.destroy();
          for (const header of ["Content-Disposition", "Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Retry-After"])
            reply.removeHeader(header);
          reply.header("Cache-Control", "no-store").type("application/json; charset=utf-8");
        }
      }
      if (authorized) return payload;
      reply.code(401);
      return JSON.stringify({detail:"登录已失效，请重新登录。"});
    });
    archiveRoutes(app, {...context, adminHandler});
    const id = (req: { params: unknown }) => (req.params as { id: string }).id;
    const questions = "/api/admin/reader/questions";
    const articles = "/api/admin/reader/articles/:id";
    app.get("/api/admin/reader/trash", adminHandler(async () => listTrash()));
    app.get(articles + "/deletion", adminHandler(async req => deletionPreview(id(req))));
    app.delete(articles, adminHandler(async (req, _reply, admin) => moveToTrash(id(req), req.body, admin.name)));
    app.post(articles + "/restore", adminHandler(async (req, _reply, admin) => restoreArticle(id(req), req.body, admin.name)));
    app.get("/api/admin/reader/read-status",adminHandler(async req=>readArticles(req.query)));
    app.get("/api/admin/reader/research", adminHandler(async req => researchHome(req.query)));
    const localResearch=(run:(input:unknown,signal:AbortSignal)=>Promise<unknown>)=>adminHandler(async (req,reply) => {
      const abort=new AbortController();
      const disconnect=()=>abort.abort();
      reply.raw.once("close",disconnect);
      try {
        return await run(req.body,abort.signal);
      }catch(error){
        if(abort.signal.aborted&&(error===abort.signal.reason||error instanceof LocalInferenceError))return;
        if(error instanceof SearchBusyError)
          return reply.code(503).header("Retry-After",String(error.retryAfter)).send({detail:"搜索繁忙，请稍后重试"});
        if(error instanceof LocalInferenceError)return reply.code(503).send({detail:error.message});
        throw error;
      }finally{reply.raw.off("close",disconnect);}
    });
    app.post("/api/admin/reader/research/answer",localResearch(answerResearch));
    app.post("/api/admin/reader/research",localResearch(research));
    app.post("/api/admin/reader/articles/:id/excerpt", adminHandler(async req => readContext(id(req),req.body)));
    app.get(questions, adminHandler(async () => ({items:await listQuestions()})));
    app.get(questions + "/:id", adminHandler(async req => readQuestion(id(req))));
    app.get(questions + "/:id/progress", adminHandler(async req=>readProgress(id(req))));
    app.post(questions + "/:id/progress", adminHandler(async (req,reply) => {
      const file=await exportProgress(id(req),req.body);
      return reply.header("Content-Disposition",'attachment; filename="research-materials.json"')
        .type("application/json; charset=utf-8").send(file);
    }));
    app.get(questions + "/:id/notes.md", adminHandler(async (req,reply) => {
      const text=await exportQuestion(id(req));
      return reply.header("Content-Disposition",`attachment; filename="research-${id(req)}.md"`)
        .type("text/markdown; charset=utf-8").send(text);
    }));
    app.post(questions, adminHandler(async (req,_reply,admin) => addQuestion(req.body,admin.name)));
    app.patch(questions + "/:id", adminHandler(async (req,_reply,admin) => updateQuestion(id(req),req.body,admin.name)));
    app.get(
      "/api/admin/reader/views",
      adminHandler(async () => ({ items: await listViews() })),
    );
    app.post(
      "/api/admin/reader/views",
      adminHandler(async (req, _reply, admin) => addView(req.body, admin.name)),
    );
    app.get(
      "/api/admin/reader/views/:id",
      adminHandler(async (req) => readView(id(req))),
    );
    app.patch(
      "/api/admin/reader/views/:id",
      adminHandler(async (req, _reply, admin) => updateView(id(req), req.body, admin.name)),
    );
    app.delete(
      "/api/admin/reader/views/:id",
      adminHandler(async (req, _reply, admin) => deleteView(id(req), req.body, admin.name)),
    );
    app.get(
      "/api/admin/reader/topics",
      adminHandler(async () => ({ items: await listManagedTopics() })),
    );
    app.post(
      "/api/admin/reader/topics",
      adminHandler(async (req, _reply, admin) => addTopic(req.body, admin.name)),
    );
    app.patch(
      "/api/admin/reader/topics/:slug",
      adminHandler(async (req, _reply, admin) =>
        updateTopic((req.params as { slug: string }).slug, req.body, admin.name),
      ),
    );
    app.get(
      articles,
      adminHandler(async (req) => {
        await requireArticle(id(req));
        const [state, note] = await Promise.all([readState(id(req)), readNote(id(req))]);
        if ((req.query as { view?: string }).view === "personal") return { state, note };
        const article = await readArticleClassification(id(req));
        const current = await currentSnapshot(id(req));
        return { article, state, note, currentSnapshot: current ? await privateSnapshot(current.id) : null };
      }),
    );
    app.patch(
      "/api/admin/reader/articles/:id/classification",
      adminHandler(async (req, _reply, admin) => saveArticleClassification(id(req), req.body, admin.name)),
    );
    app.patch(
      "/api/admin/reader/classification",
      adminHandler(async (req, _reply, admin) => saveBulkClassification(req.body, admin.name)),
    );
    app.patch(
      "/api/admin/reader/articles/:id/state",
      adminHandler(async (req, _reply, admin) => patchState(id(req), req.body, admin.name)),
    );
    app.patch(
      "/api/admin/reader/state",
      adminHandler(async (req, _reply, admin) => saveBulkState(req.body, admin.name)),
    );
    app.put(
      "/api/admin/reader/articles/:id/note",
      adminHandler(async (req, _reply, admin) => writeNote(id(req), req.body, admin.name)),
    );
    const annotations = "/api/admin/reader/articles/:id/annotations";
    app.get(
      annotations,
      adminHandler(async (req) => listAnnotations(id(req), (req.query as { location?: string }).location === "true")),
    );
    app.post(
      annotations,
      adminHandler(async (req, _reply, admin) => createAnnotation(id(req), req.body, admin.name)),
    );
    app.patch(
      annotations + "/:mark",
      adminHandler(async (req, _reply, admin) =>
        updateAnnotation(id(req), (req.params as { mark: string }).mark, req.body, admin.name),
      ),
    );
    app.delete(
      annotations + "/:mark",
      adminHandler(async (req, _reply, admin) =>
        deleteAnnotation(id(req), (req.params as { mark: string }).mark, req.body, admin.name),
      ),
    );
    app.get(
      "/api/admin/reader/articles/:id/note.md",
      adminHandler(async (req, reply) => {
        const file = await exportNote(id(req));
        return reply
          .header("Content-Disposition", `attachment; filename="${file.filename}"`)
          .type("text/markdown; charset=utf-8")
          .send(file.text);
      }),
    );
    app.post(
      "/api/admin/reader/notes/export.zip",
      adminHandler(async (req, reply) => {
        const bundle = await exportNotes(req.body);
        return reply
          .header("Content-Disposition", 'attachment; filename="reading-notes.zip"')
          .type("application/zip")
          .send(bundle);
      }),
    );
    app.get(
      "/api/admin/reader/library",
      adminHandler(async (req, reply) => {
        try {
          return await readLibrary(req.query);
        } catch (error) {
          if (error instanceof SearchBusyError)
            return reply
              .code(503)
              .header("Retry-After", String(error.retryAfter))
              .send({ detail: "搜索繁忙，请稍后重试" });
          throw error;
        }
      }),
    );
  },
});
