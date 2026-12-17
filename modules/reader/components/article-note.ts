import { ownerRequest } from "../client.ts";
import type { PersonalReading, ReaderNote } from "../contracts.ts";
import type { NoteDrafts } from "./note-drafts.ts";
import { createNoteEditor, writeOptions, type NoteView } from "./note-editor.ts";

export type NoteSession = {csrf: string; storage: NoteDrafts; signal: AbortSignal};

export function createArticleNote(
  base: string, csrf: string, initial: ReaderNote, storage: NoteDrafts,
  render: (view: NoteView<ReaderNote>) => void,
  onManualSave: () => void,
) {
  const lifetime = new AbortController();
  const editor = createNoteEditor({
    kind: "article", initial, storage: storage?.article, render, onManualSave,
    async write(saved, text) {
      const patch = {expectedVersion: saved.version, text};
      const note = await ownerRequest<ReaderNote>(base + "/note", "PUT", patch, writeOptions(csrf, patch));
      if (note.text !== text || note.version !== saved.version + 1) throw new Error("笔记保存结果不明");
      return note;
    },
    async read() {
      const fresh = await ownerRequest<PersonalReading>(base + "?view=personal", "GET", undefined, {
        csrf, signal: AbortSignal.timeout(15000),
      });
      return fresh.note;
    },
  });
  return {
    ...editor,
    session: {csrf, storage, signal: lifetime.signal},
    dispose(expired = false) {
      lifetime.abort();
      editor.dispose();
      if (expired) storage?.expire();
    },
  };
}
