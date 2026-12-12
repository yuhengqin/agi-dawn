import { load } from "cheerio";
import type { AnyNode } from "domhandler";
import { shortHash } from "@agidawn/backend/lib/ids";
import { collapseWhitespace } from "@agidawn/backend/lib/text";
import { inspectTranslation, type Finding } from "../modules/reader/translation/facts.ts";

interface Block {
  n: number;
  kind: "heading" | "text" | "caption" | "code" | "table" | "image";
  text: string;
  imageKey?: string;
  columns?: number[];
}

function imageKey(src: string, base: string | null) {
  if (!src) return undefined;
  if (src.startsWith("data:")) return shortHash(src);
  const address = URL.parse(src, base ?? undefined);
  return address ? shortHash(address.href) : undefined;
}

// Never serialize executable markup, image URLs, DOM attributes or provider metadata.
export function blocks(html: string, base: string | null): Block[] {
  const $ = load(html, null, false);
  $("script,style,template,noscript,iframe,object,button,form,[hidden],[aria-hidden=true],.katex-mathml").remove();
  const result: Block[] = [];
  function push(kind: Block["kind"], text: string, extra?: Partial<Block>) {
    result.push({ n: result.length + 1, kind, text, ...extra });
  }
  let pending = "";
  function flush(kind: Block["kind"]) {
    const text = collapseWhitespace(pending);
    if (text) push(kind, text);
    pending = "";
  }
  function visit(node: AnyNode, kind: Block["kind"]) {
    if (node.type === "text") { pending += node.data; return; }
    if (node.type !== "tag") return;
    const el = $(node);
    if (node.name === "br") { pending += "\n"; return; }
    if (el.is("img,figure svg,figure canvas")) {
      flush(kind);
      push("image", el.attr("alt") ?? el.attr("aria-label") ?? "", {
        imageKey: imageKey(el.attr("data-src") || el.attr("src") || "", base),
      });
      return;
    }
    if (el.is("pre")) {
      flush(kind);
      el.find("br").replaceWith("\n");
      push("code", el.text().replace(/\r\n?/g, "\n"));
      return;
    }
    if (el.is("table,[role=table]")) {
      flush(kind);
      const rows = el.find("tr,[role=row]").toArray().map(row =>
        $(row).find("th,td,[role=cell],[role=columnheader],[role=rowheader]").toArray().map(cell => collapseWhitespace($(cell).text())));
      push("table", rows.map(row => row.join("\t")).join("\n"), { columns: rows.map(row => row.length) });
      return;
    }
    const group = el.is("p,div,section,article,blockquote,li,dd,dt,figure,figcaption,h1,h2,h3,h4,h5,h6");
    const next = el.is("h1,h2,h3,h4,h5,h6") ? "heading" : el.is("figcaption") ? "caption" : kind;
    if (group) flush(kind);
    for (const child of node.children) visit(child, next);
    if (group) flush(next);
  }
  for (const node of $.root().contents().toArray()) visit(node, "text");
  flush("text");
  return result;
}

const prose = (items: Block[]) => items.filter(b => ["text", "heading", "caption"].includes(b.kind));
const normalize = (text: string) => text.normalize("NFKC").replace(/\s+/g, "");
const signature = (b: Block) => b.kind === "image" ? b.imageKey ?? b.text : b.text;

function differences(reference: Block[], original: Block[]) {
  return (["image", "code", "table"] as const).flatMap(kind => {
    const before = reference.filter(b => b.kind === kind), after = original.filter(b => b.kind === kind);
    if (before.length === after.length && before.every((b, i) => signature(b) === signature(after[i]!))) return [];
    return [{ kind, reference: before.map(b => b.n), original: after.map(b => b.n) }];
  });
}

function uniquePositions(items: Block[]) {
  const positions = new Map<string, number | null>();
  for (const block of items) {
    const key = normalize(block.text);
    if (key.length >= 12) positions.set(key, positions.has(key) ? null : block.n);
  }
  return positions;
}

export function compareReference(reference: Block[], original: Block[], storedAt: Date, modified: Date | null) {
  const before = prose(reference), after = prose(original);
  const from = uniquePositions(before), to = uniquePositions(after);
  const anchors: { reference: number; original: number }[] = [];
  for (const [text, pos] of from) {
    const match = to.get(text);
    if (match && pos) anchors.push({ reference: pos, original: match });
  }
  const reordered = anchors.filter((pair, i) => i > 0 && pair.original < anchors[i - 1]!.original);
  const unpaired = (items: Block[], other: Block[]) => {
    const texts = other.map(b => normalize(b.text)), full = texts.join("");
    const occurrences = new Map<string, number>();
    for (const text of texts) occurrences.set(text, (occurrences.get(text) ?? 0) + 1);
    return items.filter(b => {
      const key = normalize(b.text), count = occurrences.get(key);
      if (count === undefined) return !full.includes(key);
      occurrences.set(key, count - 1);
      return count <= 0;
    }).map(b => b.n);
  };
  const missing = unpaired(before, after);
  const extra = unpaired(after, before);
  const technical = differences(reference, original);
  const ending = normalize(after.at(-1)?.text ?? "").replace(/\.{3}$/, "");
  const cut = ending.length >= 32 ? before.filter(b => normalize(b.text).startsWith(ending) && normalize(b.text) !== ending) : [];
  const cutAt = cut.length === 1 ? { reference: cut[0]!.n, original: after.at(-1)!.n } : null;
  const changed = missing.length || extra.length || reordered.length || technical.length || cutAt;
  const tail = missing.filter(n => n > (anchors.at(-1)?.reference ?? cutAt?.reference ?? Infinity));
  const status = !anchors.length && !cutAt ? "unknown" : changed && modified && modified > storedAt ? "source-updated"
    : changed ? "review" : "no-difference-found";
  return { status, reason: status === "unknown" ? "no-shared-anchor" : undefined,
    modified, anchors, missing, cutAt, tail, extra, reordered, technical };
}

export function localClues(items: Block[]) {
  const text = prose(items);
  const controls = /^(?:copy(?: code)?|copied!?|share|subscribe(?: now)?|sign up|next (?:post|article)|previous (?:post|article)|related (?:posts|articles)|accept all cookies|复制代码|已复制|分享|订阅|上一篇|下一篇|相关文章)$/i;
  return {
    controls: text.filter(b => controls.test(b.text)).map(b => b.n),
    openEnding: /(?:…|\.{3}|\[…\]|continue reading|read more|阅读全文|继续阅读)\s*$/i.test(text.at(-1)?.text ?? ""),
    emptyTechnical: items.filter(b => ["code", "table"].includes(b.kind) && !b.text.trim()).map(b => b.n),
  };
}

export function translationClues(original: Block[], translated: Block[]) {
  const aligned = original.length === translated.length && original.every((b, i) =>
    b.kind === translated[i]!.kind && String(b.columns) === String(translated[i]!.columns));
  const clues: { n: number; kind: Finding["kind"] | "protected" | "untranslated"; level: Finding["level"]; reason: string }[] = [];
  // A paragraph removed from one version must not shift all subsequent pairs.
  if (!aligned) return { aligned, clues };
  let heading = "", lead = "";
  for (const [i, block] of original.entries()) {
    const target = translated[i]!;
    const n = block.n;
    if (block.kind === "image" || block.kind === "code") {
      if (signature(block) !== signature(target)) clues.push({ n, kind: "protected", level: "review", reason: "受保护内容有变化" });
      continue;
    }
    if (block.kind === "heading") {
      heading = block.text.slice(0, 100);
      lead = "";
    } else if (!lead && block.kind === "text") lead = block.text.slice(0, 160);
    if (block.text === target.text) {
      if (/(?:[a-z]+\s+){8}/i.test(block.text)) clues.push({ n, kind: "untranslated", level: "review", reason: "长段英文相同" });
      continue;
    }
    for (const { kind, level, reason } of inspectTranslation(block.text, target.text, heading + " " + lead)) {
      clues.push({ n, kind, level, reason });
    }
  }
  return { aligned, clues };
}
