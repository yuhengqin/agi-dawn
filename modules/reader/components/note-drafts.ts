import { readRaw, writeRaw } from "@agidawn/web/lib/local-state";
import type { ReaderNote } from "../contracts.ts";

const prefix = "agidawn-note-draft-v1-";
const encode = (text: string) => new TextEncoder().encode(text);
const digest = (text: string) => crypto.subtle.digest("SHA-256", encode(text));
const binary = (bytes: Uint8Array) => Array.from(bytes, byte => String.fromCharCode(byte)).join("");

export interface NoteDraft {
  text: string;
  version: number | null;
  // A second window may have edited or saved its own draft since we read it.
  current: () => boolean;
  remove: () => boolean;
}

// Keep the session secret, article ID and note text out of browser storage. Each
// editor owns one slot so concurrent windows cannot overwrite each other's work.
export async function openNoteDrafts(articleId: string, csrf: string, saved: ReaderNote) {
  try {
    if (!csrf || !crypto.subtle) return null;
    const session = prefix + btoa(binary(new Uint8Array(await digest(prefix + csrf)))) + "-";
    const scope = session + btoa(binary(new Uint8Array(await digest(session + articleId)))) + "-";
    const key = await crypto.subtle.importKey("raw", await digest(scope + csrf), "AES-GCM", false, ["encrypt", "decrypt"]);
    const slot = scope + crypto.randomUUID();
    const drafts: NoteDraft[] = [];
    let revision = 0;
    for (const name of Object.keys(localStorage).filter(name => name.startsWith(scope))) {
      const raw = readRaw(name);
      if (!raw) continue;
      try {
        const data = Uint8Array.from(atob(raw), c => c.charCodeAt(0));
        const decoded = await crypto.subtle.decrypt(
          {name: "AES-GCM", iv: data.slice(0, 12), additionalData: encode(name)}, key, data.slice(12),
        );
        const { text, version } = JSON.parse(new TextDecoder().decode(decoded));
        if (typeof text !== "string" || text.length > 20000 || (version !== null && (!Number.isSafeInteger(version) || version < 0))) continue;
        const current = () => readRaw(name) === raw;
        const remove = () => !current() || writeRaw(name, null);
        if (text === saved.text) remove();
        else if (current()) drafts.push({text, version, current, remove});
      } catch {
        // A damaged entry cannot replace the server note or hide other recoverable drafts.
        continue;
      }
    }
    return {
      drafts,
      async save(text: string, version: number | null) {
        const started = ++revision;
        try {
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const data = await crypto.subtle.encrypt(
            {name: "AES-GCM", iv, additionalData: encode(slot)}, key, encode(JSON.stringify({text, version})),
          );
          if (started === revision) return writeRaw(slot, btoa(binary(iv) + binary(new Uint8Array(data))));
        } catch {
          if (started === revision) return false;
        }
      },
      clear() {
        revision++;
        return writeRaw(slot, null);
      },
      expire() {
        revision++;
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
