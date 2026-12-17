import { ownerRequest } from "../client.ts";
import type { AnnotationColor, PassageAnnotation } from "../contracts.ts";
import type { NoteSession } from "./article-note.ts";
import { samePassage, type PassageDraft, type PassageTarget } from "./note-drafts.ts";
import { createNoteEditor, writeOptions, type NoteView } from "./note-editor.ts";

export const colors: Record<AnnotationColor, string> = {
  yellow: "黄色高亮", pink: "粉色下划线", blue: "蓝色下划线", ink: "墨色下划线",
};
export const deleteLabel = (mark: PassageAnnotation) => mark.note.trim() ? "删除划线和笔记" : "删除划线";

export async function writeMark(
  base: string, csrf: string, target: PassageTarget, mark: PassageAnnotation | undefined, note: string,
) {
  const {bodyKey, start, end, quote, color} = target;
  const body = mark ? {expectedVersion: mark.version, color, note} : {bodyKey, start, end, quote, color, note};
  const next = await ownerRequest<PassageAnnotation>(
    mark ? base + "/" + mark.id : base, mark ? "PATCH" : "POST", body, writeOptions(csrf, body),
  );
  if (!next || typeof next.id !== "string" || !next.id || (mark && next.id !== mark.id)
    || next.version !== (mark?.version ?? 0) + 1 || next.color !== color || next.note !== note || !samePassage(next, target)) {
    throw new Error("划线保存结果不明");
  }
  return next;
}

const savedNote = (mark?: PassageAnnotation) => ({
  mark, id: mark?.id, version: mark?.version ?? 0, text: mark?.note ?? "",
});
export type PassageNoteView = NoteView<ReturnType<typeof savedNote>> & { color: AnnotationColor; colorDirty: boolean };

export interface Selection {
  target: PassageTarget;
  mark?: PassageAnnotation;
  startDeleting?: boolean;
}
export function createPassageNote(
  base: string, session: NoteSession, {target, mark}: Selection,
  reload: () => Promise<PassageAnnotation[]>, saved: (mark: PassageAnnotation) => void,
  render: (view: PassageNoteView) => void,
  onManualSave: () => void,
) {
  let activeColor: AnnotationColor = mark?.color ?? target.color;
  let createHighlight = false;
  let latest: PassageNoteView | null = null;
  const isColorDirty = (current: { mark?: PassageAnnotation }) => current.mark
    ? activeColor !== current.mark.color
    : (createHighlight || activeColor !== target.color);
  const editor = createNoteEditor({
    kind: "passage", initial: savedNote(mark), storage: session.storage?.passage(target), onManualSave,
    extraDirty: isColorDirty,
    resetExtra: current => { createHighlight = false; activeColor = current.mark?.color ?? target.color; },
    draftColor: () => activeColor,
    applyDraft: (draft, current) => {
      const color = (draft as PassageDraft).target?.color;
      if (color && (!current.mark || (draft.id === current.id && draft.version === current.version))) {
        activeColor = color;
      }
    },
    draftMatchesSaved: (draft, current) => draft.text === current.text
      && (!current.mark || (draft as PassageDraft).target.color === current.mark.color),
    render(view) {
      latest = {...view, color: activeColor, colorDirty: isColorDirty(view.saved)};
      render(latest);
    },
    async write(previous, text) {
      const next = await writeMark(base, session.csrf, {...(previous.mark ?? target), color: activeColor}, previous.mark, text);
      createHighlight = false;
      if (!session.signal.aborted) saved(next);
      return savedNote(next);
    },
    async read() {
      const items = await reload();
      const match = items.find(item => samePassage(item, target));
      return savedNote(match);
    },
  });
  session.signal.addEventListener("abort", editor.dispose);
  return {
    ...editor,
    changeColor(chosen: AnnotationColor, createIfUnmarked = false) {
      if (activeColor === chosen && !(createIfUnmarked && !latest?.saved.mark)) return;
      activeColor = chosen;
      if (createIfUnmarked && !latest?.saved.mark) createHighlight = true;
      editor.touchExtra();
      if ((latest?.saved.mark || createHighlight) && !latest?.problem) editor.flush();
    },
    dispose() {
      session.signal.removeEventListener("abort", editor.dispose);
      editor.dispose();
    },
  };
}
