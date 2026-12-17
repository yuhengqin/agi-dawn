import { readRaw, writeRaw } from "@agidawn/web/lib/local-state";
import { annotationColors, annotationNoteLimit, annotationQuoteLimit, type AnnotationColor, type Passage, type ReaderNote } from "../contracts.ts";

const prefix = "agidawn-note-draft-v1-";
export const articleNoteLimit = 20000;
const encode = (text: string) => new TextEncoder().encode(text);
const digest = (text: string) => crypto.subtle.digest("SHA-256", encode(text));
const binary = (bytes: Uint8Array) => Array.from(bytes, byte => String.fromCharCode(byte)).join("");

export interface NoteDraft {
  text: string;
  version: number | null;
  id?: string;
  // A second window may have edited or saved its own draft since we read it.
  current: () => boolean;
  remove: () => boolean;
}

export interface PassageTarget extends Passage {
  bodyKey: string;
  color: AnnotationColor;
}
export interface PassageDraft extends NoteDraft {
  target: PassageTarget;
}
export function samePassage(a: Passage & {bodyKey: string}, b: Passage & {bodyKey: string}) {
  return a.bodyKey === b.bodyKey && a.start === b.start && a.end === b.end && a.quote === b.quote;
}
export function validTarget(target: PassageTarget) {
  return !!target && typeof target.bodyKey === "string" && /^[0-9a-f]{64}$/.test(target.bodyKey)
    && Number.isSafeInteger(target.start) && target.start >= 0 && Number.isSafeInteger(target.end)
    && typeof target.quote === "string" && !!target.quote.trim() && target.quote.length <= annotationQuoteLimit
    && target.end - target.start === target.quote.length && annotationColors.includes(target.color);
}

export type NoteDrafts = Awaited<ReturnType<typeof openNoteDrafts>>;
export type DraftSlot = NonNullable<NoteDrafts>["article"];

// Keep the session secret, article ID and note text out of browser storage. Each
// editor owns one slot so concurrent windows cannot overwrite each other's work.
export async function openNoteDrafts(articleId: string, csrf: string, saved: ReaderNote) {
  try {
    if (!csrf || !crypto.subtle) return null;
    const session = prefix + btoa(binary(new Uint8Array(await digest(prefix + csrf)))) + "-";
    const scope = session + btoa(binary(new Uint8Array(await digest(session + articleId)))) + "-";
    const key = await crypto.subtle.importKey("raw", await digest(scope + csrf), "AES-GCM", false, ["encrypt", "decrypt"]);
    const drafts: NoteDraft[] = [];
    const passages: PassageDraft[] = [];
    let expired = false;
    for (const name of Object.keys(localStorage).filter(name => name.startsWith(scope))) {
      const raw = readRaw(name);
      if (!raw) continue;
      try {
        const data = Uint8Array.from(atob(raw), c => c.charCodeAt(0));
        const decoded = await crypto.subtle.decrypt(
          {name: "AES-GCM", iv: data.slice(0, 12), additionalData: encode(name)}, key, data.slice(12),
        );
        // Leave the original whole-note format intact. Older clients ignore the
        // nested selection envelope because it has no top-level text or version.
        const value = JSON.parse(new TextDecoder().decode(decoded));
        const { text, version, id, target } = value.passage ?? value;
        if (typeof text !== "string" || text.length > articleNoteLimit || (version !== null && (!Number.isSafeInteger(version) || version < 0))) continue;
        const current = () => readRaw(name) === raw;
        const remove = () => !current() || writeRaw(name, null);
        if (value.passage) {
          if (!validTarget(target) || !text.trim() || text.length > annotationNoteLimit) continue;
          if (id !== undefined && (typeof id !== "string" || !id)) continue;
          if (current()) passages.push({target, id, text, version, current, remove});
        } else if (text === saved.text) remove();
        else if (current()) drafts.push({text, version, current, remove});
      } catch {
        // A damaged entry cannot replace the server note or hide other recoverable drafts.
        continue;
      }
    }
    function createSlot(drafts: NoteDraft[], target?: PassageTarget) {
      const slot = scope + crypto.randomUUID();
      let revision = 0;
      return {
        drafts,
        async save(text: string, version: number | null, id?: string, color?: AnnotationColor) {
          const limit = target ? annotationNoteLimit : articleNoteLimit;
          if (text.length > limit) return false;
          const started = ++revision;
          try {
            const nextTarget = target && color ? {...target, color} : target;
            const value = nextTarget ? {passage: {target: nextTarget, id, text, version}} : {text, version};
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const data = await crypto.subtle.encrypt(
              {name: "AES-GCM", iv, additionalData: encode(slot)}, key, encode(JSON.stringify(value)),
            );
            if (!expired && started === revision) return writeRaw(slot, btoa(binary(iv) + binary(new Uint8Array(data))));
          } catch {
            if (started === revision) return false;
          }
        },
        clear() {
          revision++;
          return writeRaw(slot, null);
        },
      };
    }
    return {
      article: createSlot(drafts),
      passages,
      passage(target: PassageTarget) {
        return createSlot(passages.filter(draft => samePassage(draft.target, target)), target);
      },
      expire() {
        expired = true;
        try {
          for (const name of Object.keys(localStorage)) if (name.startsWith(session)) localStorage.removeItem(name);
        } catch {
          // Storage may have been revoked. A later session cannot decrypt these entries.
        }
      },
    };
  } catch {
    // Private browsing or an insecure origin can disable storage or Web Crypto.
    return null;
  }
}
