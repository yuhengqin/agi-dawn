import { OwnerRequestError } from "../client.ts";
import { dismissToast, toast } from "../../../apps/web/app/components/ui/Toast.tsx";
import type { AnnotationColor } from "../contracts.ts";
import type { DraftSlot, NoteDraft } from "./note-drafts.ts";

const savedToastKey = "note-saved";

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

export const unconfirmedNote = "保存结果未确认，草稿已保留。请先核对已保存的内容。";

export function noteStatus(view: NoteView<SavedNote>) {
  return view.comparing ? "载入中…" : view.problem === "failed" ? "保存结果未确认" : view.problem ? "待核对" :
    view.saving ? "保存中…" : view.dirty ? "未保存" : view.recovery ? "有草稿" : "已同步";
}

export function saveTip(view: NoteView<SavedNote>, enabled: boolean) {
  const status = noteStatus(view);
  return enabled ? "立即保存 (Ctrl+S)" : status === "已同步" ? "已同步 (Ctrl+S)" : status;
}

// Escaped long notes and quotes may exceed the browser's keepalive quota.
export function writeOptions(csrf: string, body: unknown) {
  return {csrf, keepalive: new Blob([JSON.stringify(body)]).size <= 65536, signal: AbortSignal.timeout(15000)};
}

// Timers, explicit saves and navigation share one request and confirmed version
// per editor. An annotation also has an identity which may change on recreation.
export function createNoteEditor<T extends SavedNote>({
  kind, initial, storage, write, read, render, onManualSave, extraDirty, resetExtra, draftColor, applyDraft, draftMatchesSaved,
}: {
  kind: "article" | "passage";
  initial: T;
  storage?: DraftSlot;
  write: (saved: T, text: string) => Promise<T>;
  read: () => Promise<T>;
  render: (view: NoteView<T>) => void;
  onManualSave: () => void;
  extraDirty?: (saved: T) => boolean;
  resetExtra?: (saved: T) => void;
  draftColor?: () => AnnotationColor | undefined;
  applyDraft?: (draft: NoteDraft, saved: T) => void;
  draftMatchesSaved?: (draft: NoteDraft, saved: T) => boolean;
}) {
  let saved = initial, text = initial.text, active = true, composing = false, due = false;
  let saving = false, queued = false, comparing = false, review = false;
  let editing = false, autoSaved = false;
  let problem: NoteView<T>["problem"] = null, localFailed = !storage, paused = false;
  let idle: number | undefined, deadline: number | undefined;
  let recovered: NoteDraft | undefined;
  let textSeq = 0, extraSeq = 0, textEditedLocally = false, extraEditedLocally = false;
  const label = kind === "article" ? "笔记" : "选区笔记";
  const errorKey = kind + "-note";
  const drafts = storage?.drafts ?? [];
  const blank = () => kind === "passage" && !text.trim();
  const hasMetaDirty = () => !!extraDirty?.(saved);
  const textNeedsWrite = () => kind === "article" ? text !== saved.text : (!!text.trim() && text !== saved.text);
  const metaNeedsWrite = () => kind === "passage" && hasMetaDirty();
  const needsWrite = () => textNeedsWrite() || metaNeedsWrite();
  const dirty = () => saving || !!problem || (blank() ? "" : text) !== saved.text || metaNeedsWrite();
  function update() {
    if (!active) return;
    const recovery = !dirty()
      ? drafts.find(draft => draft.current() && !(draftMatchesSaved ? draftMatchesSaved(draft, saved) : draft.text === saved.text))
      : undefined;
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
    void storage?.save(text, review ? null : saved.version, saved.id, draftColor?.()).then(ok => {
      if (!active || ok === undefined) return;
      const failed = localFailed;
      localFailed = !ok;
      if (ok) forgetRecovered();
      if (localFailed !== failed) update();
    });
  }
  function schedule() {
    window.clearTimeout(idle);
    if (paused || comparing || problem || !dirty() || (blank() && !metaNeedsWrite())) {
      cancelTimers();
      return;
    }
    if (!composing) idle = window.setTimeout(flush, due ? 0 : 1000);
    deadline ??= window.setTimeout(flush, 15000);
  }
  function edit(value: string) {
    textSeq++;
    textEditedLocally = true;
    text = value;
    backup();
    schedule();
    update();
  }
  function touchExtra() {
    extraSeq++;
    extraEditedLocally = true;
    backup();
    schedule();
    update();
  }
  function flush(mode: "auto" | "manual" = "auto") {
    if (!active || paused || comparing || problem || (blank() && !metaNeedsWrite())) return;
    // Keep the deadline across successive IME conversions, but never send
    // partially composed characters. Save as soon as the final input arrives.
    if (composing) { due = true; return; }
    cancelTimers();
    if (saving) { queued = true; return; }
    persist(mode);
  }
  // 离开编辑和最后一次写入确认可能以任意顺序发生。
  function announceAutoSave() {
    if (editing || !autoSaved || dirty() || comparing) return;
    autoSaved = false;
    toast("已为您自动保存", "ok", {key: savedToastKey});
  }
  function setEditing(value: boolean) {
    if (!active || editing === value) return;
    editing = value;
    if (editing) autoSaved = false;
    else {
      flush();
      announceAutoSave();
    }
  }
  function persist(mode: "auto" | "manual" | "clear") {
    const forceClear = mode === "clear";
    if (!forceClear && !needsWrite()) return;
    const payloadText = forceClear ? "" : (blank() ? (saved.id ? saved.text : "") : text);
    const tSeq = textSeq, eSeq = extraSeq;
    saving = true;
    update();
    void write(saved, payloadText).then(note => {
      if (!active) return;
      // 单独更改划线颜色也会递增版本号，但没有保存笔记文字。
      autoSaved = mode === "auto" && (autoSaved || note.text !== saved.text);
      saved = note;
      if (textSeq === tSeq) {
        // 清除成功后再移除原有草稿，请求期间新输入的内容仍由下一次保存处理。
        if (forceClear) text = "";
        textEditedLocally = false;
      }
      if (extraSeq === eSeq) extraEditedLocally = false;
      // A stale acknowledgement must not claim the text still being typed has been saved.
      if (needsWrite() || (blank() && saved.text)) return;
      dismissToast(errorKey);
      if (forceClear) toast("已清除笔记", "ok", {key: savedToastKey});
      else if (mode === "manual") {
        onManualSave();
        toast("已保存", "ok", {key: savedToastKey});
      }
    }).catch(error => {
      if (!active) return;
      autoSaved = false;
      problem = error instanceof OwnerRequestError && error.status === 409 ? "conflict" : "failed";
      if (!(error instanceof OwnerRequestError && error.status === 401)) {
        dismissToast(savedToastKey);
        toast(label + (problem === "conflict" ? "保存冲突，请核对" : "保存结果未确认，草稿已保留"), "error", {key: errorKey, duration: 6000});
      }
    }).finally(() => {
      if (!active) return;
      saving = false;
      const again = queued;
      queued = false;
      if (problem || !dirty()) cancelTimers();
      backup();
      update();
      announceAutoSave();
      if (!problem && (again || needsWrite())) {
        if (composing) due = true;
        else flush();
      }
    });
  }
  async function compare() {
    if (!active || saving || comparing) return;
    cancelTimers();
    autoSaved = false;
    comparing = true;
    update();
    try {
      const tBefore = textSeq, eBefore = extraSeq;
      const tDirty = textEditedLocally || text !== saved.text;
      const eDirty = extraEditedLocally || hasMetaDirty();
      const fresh = await read();
      if (!active) return;
      // Only adopt fresh server fields independently when that field had no local edits
      // before or during the read.
      if (!tDirty && textSeq === tBefore) {
        text = fresh.text;
        textEditedLocally = false;
      }
      if (!eDirty && extraSeq === eBefore) {
        resetExtra?.(fresh);
        extraEditedLocally = false;
      }
      saved = fresh;
      review = text !== saved.text || hasMetaDirty();
      problem = review ? "conflict" : null;
      if (!review) {
        dismissToast(errorKey);
        if (textSeq === tBefore) textEditedLocally = false;
        if (extraSeq === eBefore) extraEditedLocally = false;
      }
      backup();
    } catch {
      if (active) problem = "compare";
    } finally {
      comparing = false;
      update();
    }
  }
  function saveNow() {
    if (!active || paused || composing || comparing || problem) return;
    if (blank() && !metaNeedsWrite()) return;
    flush("manual");
  }
  function overwrite() {
    if (!active || paused || composing || comparing) return;
    if (blank() && !metaNeedsWrite()) return;
    if (problem && !review && (kind === "passage" || problem !== "failed")) return;
    if (problem === "failed" && !needsWrite()) { void compare(); return; }
    problem = null;
    review = false;
    if (!needsWrite() && !saving) { backup(); update(); return; }
    flush("manual");
  }
  function hidden() {
    if (document.visibilityState === "hidden") flush();
  }
  document.addEventListener("visibilitychange", hidden);
  const pageHide = () => flush();
  window.addEventListener("pagehide", pageHide);
  update();
  return {
    edit, touchExtra, flush, compare, saveNow, overwrite, setEditing,
    refresh() { update(); },
    pause(value: boolean) {
      paused = value;
      schedule();
    },
    clearPassage() {
      if (!active || paused || !saved.text || saving || composing || comparing || (problem && !review)) return;
      cancelTimers();
      problem = null;
      review = false;
      persist("clear");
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
      applyDraft?.(draft, saved);
      if (hasMetaDirty()) extraEditedLocally = true;
      edit(draft.text);
      toast("已恢复本机草稿");
    },
    discard(draft: NoteDraft) {
      if (draft.remove()) toast("本机草稿已移除");
      else {
        localFailed = true;
        toast("未能移除本机草稿，请重试", "error");
      }
      update();
    },
    adopt() {
      if (saving || comparing) return;
      dismissToast(errorKey);
      autoSaved = false;
      review = false;
      problem = null;
      resetExtra?.(saved);
      edit(saved.text);
      textEditedLocally = false;
      extraEditedLocally = false;
    },
    dispose() {
      active = false;
      cancelTimers();
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", pageHide);
    },
  };
}
