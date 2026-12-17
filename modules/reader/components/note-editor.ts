import { OwnerRequestError } from "../client.ts";
import type { DraftSlot, NoteDraft } from "./note-drafts.ts";

interface SavedNote { text: string; version: number; id?: string }
export interface NoteView<T extends SavedNote> {
  saved: T;
  text: string;
  dirty: boolean;
  saving: boolean;
  problem: "conflict" | "failed" | "compare" | null;
  comparing: boolean;
  review: boolean;
  recovery?: NoteDraft;
  localFailed: boolean;
}

// Escaped long notes and quotes may exceed the browser's keepalive quota.
export function writeOptions(csrf: string, body: unknown) {
  return {csrf, keepalive: new Blob([JSON.stringify(body)]).size <= 65536, signal: AbortSignal.timeout(15000)};
}

// Timers, explicit saves and navigation share one request and confirmed version
// per editor. An annotation also has an identity which may change on recreation.
export function createNoteEditor<T extends SavedNote>({
  kind, initial, storage, write, read, render,
}: {
  kind: "article" | "passage";
  initial: T;
  storage?: DraftSlot;
  write: (saved: T, text: string) => Promise<T>;
  read: () => Promise<T>;
  render: (view: NoteView<T>) => void;
}) {
  let saved = initial, text = initial.text, active = true, composing = false, due = false;
  let saving = false, queued = false, comparing = false, review = false;
  let queuedMeta: ((saved: T) => Promise<T>) | null = null;
  let problem: NoteView<T>["problem"] = null, localFailed = !storage, paused = false;
  let idle: number | undefined, deadline: number | undefined;
  let recovered: NoteDraft | undefined;
  const drafts = storage?.drafts ?? [];
  const blank = () => kind === "passage" && !text.trim();
  const dirty = () => saving || !!problem || (blank() ? "" : text) !== saved.text;
  function update() {
    if (!active) return;
    const recovery = !dirty() ? drafts.find(draft => draft.current() && draft.text !== saved.text) : undefined;
    render({saved, text, dirty: dirty(), saving, problem, comparing, review, recovery, localFailed});
  }
  function cancelTimers() {
    window.clearTimeout(idle);
    window.clearTimeout(deadline);
    idle = deadline = undefined;
    due = false;
  }
  function forgetRecovered() {
    if (recovered && !recovered.remove()) localFailed = true;
    recovered = undefined;
  }
  function backup() {
    if (!dirty() || blank()) {
      forgetRecovered();
      if (storage) localFailed = !storage.clear();
      return;
    }
    // A comparison alone must never authorize an overwrite after a reload.
    void storage?.save(text, review ? null : saved.version, saved.id).then(ok => {
      if (!active || ok === undefined) return;
      const failed = localFailed;
      localFailed = !ok;
      if (ok) forgetRecovered();
      if (localFailed !== failed) update();
    });
  }
  function schedule() {
    window.clearTimeout(idle);
    if (paused || comparing || problem || !dirty() || blank()) {
      cancelTimers();
      return;
    }
    if (!composing) idle = window.setTimeout(flush, due ? 0 : 1000);
    deadline ??= window.setTimeout(flush, 15000);
  }
  function edit(value: string) {
    text = value;
    backup();
    schedule();
    update();
  }
  function flush() {
    if (!active || paused || comparing || problem || blank()) return;
    // Keep the deadline across successive IME conversions, but never send
    // partially composed characters. Save as soon as the final input arrives.
    if (composing) { due = true; return; }
    cancelTimers();
    if (saving) { queued = true; return; }
    persist();
  }
  function persist() {
    if (text === saved.text) {
      if (queuedMeta && !saving) {
        const meta = queuedMeta;
        queuedMeta = null;
        syncMeta(meta);
      }
      return;
    }
    saving = true;
    update();
    void write(saved, text).then(note => {
      if (!active) return;
      saved = note;
    }).catch(error => {
      if (!active) return;
      problem = error instanceof OwnerRequestError && error.status === 409 ? "conflict" : "failed";
    }).finally(() => {
      if (!active) return;
      saving = false;
      const again = queued;
      const meta = queuedMeta;
      queued = false;
      queuedMeta = null;
      if (problem || !dirty()) cancelTimers();
      backup();
      update();
      if (again && !problem) flush();
      else if (meta && !problem) syncMeta(meta);
    });
  }
  function syncMeta(work: (current: T) => Promise<T>) {
    if (!active || paused || comparing || problem) return;
    if (saving) { queuedMeta = work; return; }
    saving = true;
    update();
    void work(saved).then(note => {
      if (!active) return;
      saved = note;
    }).catch(error => {
      if (!active) return;
      problem = error instanceof OwnerRequestError && error.status === 409 ? "conflict" : "failed";
    }).finally(() => {
      if (!active) return;
      saving = false;
      const again = queued;
      const meta = queuedMeta;
      queued = false;
      queuedMeta = null;
      if (problem || !dirty()) cancelTimers();
      backup();
      update();
      if (again && !problem) flush();
      else if (meta && !problem) syncMeta(meta);
    });
  }
  async function compare() {
    if (!active || saving || comparing) return;
    cancelTimers();
    comparing = true;
    update();
    try {
      const fresh = await read();
      if (!active) return;
      // A failed delete may have started a reload with an untouched editor.
      // Recheck after the read so newer typing is never replaced.
      if (!dirty()) text = fresh.text;
      saved = fresh;
      review = text !== saved.text;
      problem = review ? "conflict" : null;
      backup();
    } catch {
      if (active) problem = "compare";
    } finally {
      comparing = false;
      update();
    }
  }
  function saveNow() {
    if (!active || paused || composing || comparing || blank()) return;
    if (problem && !review && (kind === "passage" || problem !== "failed")) return;
    if (problem === "failed" && text === saved.text) { void compare(); return; }
    problem = null;
    review = false;
    if (text === saved.text && !saving) { backup(); update(); return; }
    flush();
  }
  function hidden() {
    if (document.visibilityState === "hidden") flush();
  }
  document.addEventListener("visibilitychange", hidden);
  window.addEventListener("pagehide", flush);
  update();
  return {
    edit, flush, compare, saveNow, syncMeta,
    refresh() { update(); },
    pause(value: boolean) {
      paused = value;
      schedule();
    },
    clearPassage() {
      if (!active || paused || !blank() || !saved.text || saving || composing || comparing || (problem && !review)) return;
      text = "";
      problem = null;
      review = false;
      persist();
    },
    composition(start: boolean) {
      composing = start;
      schedule();
    },
    recover(draft: NoteDraft) {
      if (!draft.current() || dirty()) { update(); return; }
      recovered = draft;
      if (draft.version !== saved.version || draft.id !== saved.id) {
        problem = "conflict";
        review = true;
      }
      edit(draft.text);
    },
    discard(draft: NoteDraft) {
      if (!draft.remove()) localFailed = true;
      update();
    },
    adopt() {
      if (saving || comparing) return;
      review = false;
      problem = null;
      edit(saved.text);
    },
    dispose() {
      active = false;
      cancelTimers();
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", flush);
    },
  };
}
