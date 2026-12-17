// Client-side admin commands: same-origin fetch to /api/admin/* with the session's CSRF token, a
// stable Idempotency-Key per submitted command, and a revalidation of the page's loaders on success.
import { useCallback, useEffect, useRef, useState } from "react";
import { useRevalidator, useRouteLoaderData } from "react-router";
import { ADMIN_SESSION_ENDED, type AdminJobResult, type AdminMe } from "@agidawn/contracts/admin";
import { toast } from "../../components/ui/Toast";

/** A command the api refused; the message is its explanation. */
class AdminError extends Error {}

function useAdminMe(): AdminMe {
  return (useRouteLoaderData("admin-layout") as { me: AdminMe } | undefined)?.me ?? { name: "", csrf: "", dev: false };
}

function newKey() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function jobMessage(result: AdminJobResult, task: string) {
  if (typeof result.jobId === "string" && result.jobId.trim() && (!result.status || result.status === "queued")) return task + "已排队，尚未确认执行结果。";
  if (result.jobId === null && result.status === "existing") return "队列中已有" + task + "，没有重复提交。";
  if (result.jobId === null && result.status === "skipped") return "不符合处理条件，已跳过" + task + "。";
  return task + "提交结果未确认，请先核对。";
}

export function useAdminAction() {
  const me = useAdminMe();
  const revalidator = useRevalidator();
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<{label:string;message:string} | null>(null);
  const running = useRef(false);
  const keys = useRef(new Map<string, string>());

  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    const invalidate = () => { active.current = false; };
    window.addEventListener(ADMIN_SESSION_ENDED, invalidate);
    return () => { invalidate(); window.removeEventListener(ADMIN_SESSION_ENDED, invalidate); };
  }, []);

  const run = useCallback(
    async <T = unknown>(
      method: "POST" | "PATCH" | "PUT" | "DELETE",
      path: string,
      body?: unknown,
      opts: { success?: string; label?: string; revalidate?: boolean; accept?: (value: T) => boolean } = {},
    ): Promise<T | null> => {
      if (running.current || !active.current) return null;
      running.current = true;
      setFailure(null);
      const label = opts.label ?? `${method} ${path}`;
      // The same command retried after a failure keeps its key, so paid work is not repeated.
      const key = keys.current.get(label) ?? newKey();
      keys.current.set(label, key);
      setPending(label);
      try {
        const res = await fetch(path, {
          method,
          credentials: "same-origin",
          // A JSON content type with no body is refused, so commands without a body send neither.
          headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), "x-csrf-token": me.csrf, "idempotency-key": key },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (res.status === 401) {
          window.dispatchEvent(new Event(ADMIN_SESSION_ENDED));
          return null;
        }
        const text = await res.text();
        if (!active.current) return null;
        const json = text ? JSON.parse(text) : null;
        if (!res.ok) throw new AdminError(json?.detail ?? `请求失败（${res.status}）`);
        if (opts.accept && !opts.accept(json)) throw new AdminError("请求结果未确认，请重新核对");
        keys.current.delete(label);
        if (opts.success) toast(opts.success, "ok", { key: path });
        if (opts.revalidate !== false) revalidator.revalidate();
        // null means failure to callers; an empty success (204) is an empty object.
        return (json ?? {}) as T;
      } catch (error) {
        if (active.current) {
          const message = error instanceof AdminError ? error.message : "未能确认请求结果，请刷新核对";
          setFailure({label, message});
          toast(message, "error", { key: path, duration: 6000 });
        }
        return null;
      } finally {
        running.current = false;
        setPending(null);
      }
    },
    [me.csrf, revalidator],
  );

  return { run, pending, failure, busy: pending !== null || revalidator.state === "loading" };
}
