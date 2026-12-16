import { OwnerRequestError, ownerRequest } from "../client.ts";
import type { PersonalReading, ReaderNote } from "../contracts.ts";
import type { NoteDraft, openNoteDrafts } from "./note-drafts.ts";

export interface NoteView {
  saved: ReaderNote;
  text: string;
  dirty: boolean;
  saving: boolean;
  problem: "conflict" | "failed" | "compare" | null;
  comparing: boolean;
  review: boolean;
  recovery?: NoteDraft;
  localFailed: boolean;
}

// One editor per article and authenticated session. Timers, immediate saves and
// navigation all share the same in-flight request and confirmed version.
export function createArticleNote(
  base: string, csrf: string, initial: ReaderNote, storage: Awaited<ReturnType<typeof openNoteDrafts>>,
  render: (view: NoteView) => void,
) {
  let saved = initial, text = initial.text, active = true, composing = false, due = false;
  let saving = false, queued = false, comparing = false, review = false;
  let problem: NoteView["problem"] = null, localFailed = !storage;
  let idle: number | undefined, deadline: number | undefined;
  let recovered: NoteDraft | undefined;
  const drafts = storage?.drafts ?? [];
  const dirty = () => saving || !!problem || text !== saved.text;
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
    if (!dirty()) {
      forgetRecovered();
      if (storage) localFailed = !storage.clear();
      return;
    }
    // A comparison alone must never authorize an overwrite after a reload.
    void storage?.save(text, review ? null : saved.version).then(ok => {
      if (!active || ok === undefined) return;
      const failed = localFailed;
      localFailed = !ok;
      if (ok) forgetRecovered();
      if (localFailed !== failed) update();
    });
  }
  function schedule() {
    window.clearTimeout(idle);
    if (problem || !dirty()) {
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
    if (!active || problem) return;
    // Keep the deadline across successive IME conversions, but never send
    // partially composed characters. Save as soon as the final input arrives.
    if (composing) { due = true; return; }
    cancelTimers();
    if (saving) { queued = true; return; }
    if (text === saved.text) return;
    const patch = {expectedVersion: saved.version, text};
    saving = true;
    update();
    // Keep normal writes available even when an escaped 20,000-character note
    // exceeds the browser's keepalive quota.
    const keepalive = new Blob([JSON.stringify(patch)]).size <= 65536;
    void ownerRequest<ReaderNote>(base + "/note", "PUT", patch, {
      csrf, keepalive, signal: AbortSignal.timeout(15000),
    }).then(note => {
      if (!active) return;
      if (note.text !== patch.text || note.version !== patch.expectedVersion + 1) throw new Error("笔记保存结果不明");
      saved = note;
    }).catch(error => {
      if (!active) return;
      problem = error instanceof OwnerRequestError && error.status === 409 ? "conflict" : "failed";
    }).finally(() => {
      if (!active) return;
      saving = false;
      const again = queued;
      queued = false;
      if (problem || !dirty()) cancelTimers();
      backup();
      update();
      if (again) flush();
    });
  }
  async function compare() {
    if (!active || !problem || comparing) return;
    comparing = true;
    update();
    try {
      const fresh = await ownerRequest<PersonalReading>(base + "?view=personal", "GET", undefined, {
        csrf, signal: AbortSignal.timeout(15000),
      });
      if (!active) return;
      saved = fresh.note;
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
    if (composing || comparing || (problem && problem !== "failed" && !review)) return;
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
    csrf, edit, flush, compare, saveNow,
    composition(start: boolean) {
      composing = start;
      schedule();
    },
    recover(draft: NoteDraft) {
      if (!draft.current() || dirty()) { update(); return; }
      recovered = draft;
      if (draft.version !== saved.version) {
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
      if (!review) return;
      review = false;
      problem = null;
      edit(saved.text);
    },
    dispose(expired = false) {
      active = false;
      cancelTimers();
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", flush);
      if (expired) storage?.expire();
    },
  };
}
