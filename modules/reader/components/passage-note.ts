import { ownerRequest } from "../client.ts";
import type { AnnotationColor, PassageAnnotation } from "../contracts.ts";
import type { NoteSession } from "./article-note.ts";
import { samePassage, type PassageTarget } from "./note-drafts.ts";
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
export type PassageNoteView = NoteView<ReturnType<typeof savedNote>> & { color: AnnotationColor };

export interface Selection {
  target: PassageTarget;
  mark?: PassageAnnotation;
  fromList?: boolean;
  deleting?: boolean;
}
export function createPassageNote(
  base: string, session: NoteSession, {target, mark}: Selection,
  reload: () => Promise<PassageAnnotation[]>, saved: (mark: PassageAnnotation) => void,
  render: (view: PassageNoteView) => void,
) {
  let activeColor: AnnotationColor = mark?.color ?? target.color;
  let latest: PassageNoteView | null = null;
  const editor = createNoteEditor({
    kind: "passage", initial: savedNote(mark), storage: session.storage?.passage(target),
    render(view) {
      latest = {...view, color: activeColor};
      render(latest);
    },
    async write(previous, text) {
      const next = await writeMark(base, session.csrf, {...(previous.mark ?? target), color: activeColor}, previous.mark, text);
      if (!session.signal.aborted) saved(next);
      return savedNote(next);
    },
    async read() {
      const items = await reload();
      const match = items.find(item => samePassage(item, target));
      if (match && (!latest?.dirty || activeColor === latest.saved.mark?.color)) activeColor = match.color;
      return savedNote(match);
    },
  });
  session.signal.addEventListener("abort", editor.dispose);
  return {
    ...editor,
    changeColor(chosen: AnnotationColor) {
      if (activeColor === chosen) return;
      activeColor = chosen;
      editor.refresh();
      const currentMark = latest?.saved.mark;
      if (!currentMark) return;
      if (latest?.dirty && latest.text.trim()) {
        editor.flush();
      } else {
        editor.syncMeta(async previous => {
          if (!previous.mark) return previous;
          const next = await writeMark(base, session.csrf, {...previous.mark, color: activeColor}, previous.mark, previous.text);
          if (!session.signal.aborted) saved(next);
          return savedNote(next);
        });
      }
    },
    dispose() {
      session.signal.removeEventListener("abort", editor.dispose);
      editor.dispose();
    },
  };
}
