import type { FastifyReply, FastifyRequest } from "fastify";
import { ReaderQueryError, SearchBusyError } from "@agidawn/backend/publication/query";
import { QueryError, sendProblem } from "./respond.ts";

type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export function siteHandler(fn: Handler): Handler {
  return async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    try {
      return await fn(req, reply);
    } catch (error) {
      if (error instanceof ReaderQueryError || error instanceof QueryError) {
        return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: error.message });
      }
      if (error instanceof SearchBusyError) {
        req.log.warn({ err: error, reason: "search_capacity_exhausted", status: 503 }, "search busy");
        return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "search busy", retryAfter: error.retryAfter });
      }
      req.log.error({ err: error }, "site read failed");
      return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "temporarily unavailable", retryAfter: 10 });
    }
  };
}
