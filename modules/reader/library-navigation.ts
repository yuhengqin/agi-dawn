import {readerViewQueryKeys} from "./contracts.ts";

const libraryKeys = [...readerViewQueryKeys, "limit", "cursor"];

export function librarySearch(value: string) {
  const source = new URLSearchParams(value);
  const query = new URLSearchParams();
  for (const key of libraryKeys) {
    const entry = source.get(key);
    if (entry) query.set(key, entry);
  }
  return query.size ? "?" + query : "";
}

// Only cursor values cross page boundaries. Destinations always use the current allowlisted filters.
export function libraryTrail(state: unknown): string[] {
  const trail = (state as {libraryTrail?:unknown} | null)?.libraryTrail;
  return Array.isArray(trail) && trail.every(value=>typeof value==="string" && /^[\w.-]{0,1000}$/.test(value)) ? trail : [];
}

export function libraryReturn(state: unknown) {
  const key = (state as {libraryKey?:unknown} | null)?.libraryKey;
  return typeof key==="string" ? {libraryKey:key,libraryTrail:libraryTrail(state)} : undefined;
}

export function withLibrarySearch(path: string, search: string) {
  return search ? path + "?" + new URLSearchParams({library: search}) : path;
}

export function noteReviewHref(applied:Record<string,string>={}) {
  const query=new URLSearchParams(librarySearch(new URLSearchParams(applied).toString()));
  query.delete("limit");query.delete("cursor");
  query.set("hasNote","recorded");query.set("sort","note-updated");
  return "/admin/reader?"+query;
}
