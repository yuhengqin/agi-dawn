import { useEffect, useRef, useState } from "react";
import { useOutletContext } from "react-router";
import { Button } from "./ui";

// A failed comparison must not replace the editor with a route error boundary.
export function useAdminRecord<T>(initial: T, path: string) {
  const { expireSession } = useOutletContext<{ expireSession: () => void }>();
  const [fresh, setFresh] = useState<{ initial: T; value: T }>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [initial, path]);
  async function reload() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const response = await fetch(path, {
      cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
    });
    if (controller.signal.aborted) return;
    if (response.status === 401) return expireSession();
    if (!response.ok) throw new Error("无法读取已保存的内容");
    const value = await response.json() as T;
    if (!controller.signal.aborted) setFresh({ initial, value });
  }
  return { record: fresh && fresh.initial === initial ? fresh.value : initial, reload };
}

// The parent is keyed by record ID. Revalidation may change the version without changing
// any editable fields (e.g. pausing a source). Keep only edits, never a stale copy of the row.
export function useAdminDraft<T extends Record<string, string | number | boolean>>(
  reload: () => Promise<void>, saved: T, labels: Record<keyof T, string>, options?: Partial<Record<keyof T, Record<string, string>>>
) {
  const [edits, setEdits] = useState<Partial<{ [K in keyof T]: { before: T[K]; value: T[K] } }>>({});
  const [failed, setFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  async function compare() {
    setChecking(true);
    setUnavailable(false);
    try {
      await reload();
      setFailed(false);
    } catch {
      setUnavailable(true);
    } finally {
      setChecking(false);
    }
  }
  const draft = { ...saved };
  const keys = Object.keys(saved) as Array<keyof T>;
  const conflicts: Array<keyof T> = [];
  const applied: Array<keyof T> = [];
  for (const key of keys) {
    const edit = edits[key];
    if (!edit) continue;
    if (edit.value === saved[key]) { applied.push(key); continue; }
    draft[key] = edit.value;
    if (edit.before !== saved[key]) conflicts.push(key);
  }
  // A reload can confirm a write whose response was lost. Do not revive those edits later.
  if (applied.length) {
    const remaining = { ...edits };
    for (const key of applied) delete remaining[key];
    setEdits(remaining);
    if (!Object.keys(remaining).length) setFailed(false);
  }
  const dirty = keys.some(key => draft[key] !== saved[key]);
  function update(next: T) {
    const changes = { ...edits };
    for (const key of keys) {
      if (next[key] === saved[key]) delete changes[key];
      else changes[key] = { before: edits[key]?.before ?? saved[key], value: next[key] };
    }
    setEdits(changes);
  }
  function reset() { setEdits({}); setFailed(false); }
  function keepLocal() {
    const next = { ...edits };
    for (const key of conflicts) next[key] = { before: saved[key], value: draft[key] };
    setEdits(next);
    setFailed(false);
  }
  function display(key: keyof T) {
    const value = saved[key];
    if (typeof value === "boolean") return value ? "是" : "否";
    return options?.[key]?.[String(value)] ?? (String(value) || "空");
  }
  const conflict = conflicts.length > 0;
  const notice = conflict ? (
    <div role="alert" className="my-3 space-y-2 rounded-control bg-bg-sunk p-3 text-sm">
      <p>以下字段已有新版本。你的输入已保留，请核对后再保存。</p>
      {conflicts.map(key => <p key={String(key)} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {labels[key]}（已保存）　{display(key)}
      </p>)}
      <Button onClick={keepLocal}>已核对，保留我的输入</Button>
      <Button className="ml-2" onClick={reset}>放弃本项草稿</Button>
    </div>
  ) : failed ? (
    <div role="status" className="my-2 text-sm">输入已保留。请核对已保存的内容后再试。
      {unavailable && <span>核对失败，稍后可重试。</span>}
      <Button type="button" tone="ghost" busy={checking} onClick={compare}>重新载入核对</Button>
    </div>
  ) : null;
  return { draft, dirty, update, reset, conflict: conflict || checking, notice, failed: () => { setUnavailable(false); setFailed(true); } };
}
