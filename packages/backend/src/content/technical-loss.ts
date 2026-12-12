import type { BodyIssue } from "@agidawn/contracts/site";
import { componentHidden, type ContentDocument, type ContentElement } from "./components.ts";

const compact = (text: string) => text.replace(/\s+/g, "");
const excluded = (element: ContentElement) => {
  for (let node: ContentElement | null = element; node; node = node.parentElement) {
    if (componentHidden(node) || /(?:^|[\s_-])(?:promo|hidden|sr-only)(?:$|[\s_-])/i.test(node.className)) return true;
  }
  return false;
};

/** Readability mutates the DOM. Record only substantial, in-flow examples after site exclusions. */
export function technicalLossCheck(document: ContentDocument) {
  const examples: { before: string; text: string; after: string; kind: string }[] = [];
  for (const block of document.querySelectorAll("article pre,article table")) {
    if (examples.length >= 64) break;
    const prev = block.previousElementSibling, next = block.nextElementSibling;
    if (prev?.localName !== "p" || next?.localName !== "p") continue;
    if (block.closest("nav,header,footer,aside,details,template,form,[role],[inert],figure,blockquote")
      || excluded(block) || componentHidden(prev) || componentHidden(next)
      || block.querySelector("script,style,button,[hidden],[aria-hidden=true],[style],img,svg")) continue;
    if (block.localName === "pre" ? !block.querySelector("code") : !block.querySelector("th") || !block.querySelector("td")) continue;
    const before = compact(prev.textContent ?? ""), after = compact(next.textContent ?? "");
    const text = compact(block.textContent ?? "");
    if (before.length >= 40 && after.length >= 40 && before !== after && text.length >= 32) {
      examples.push({ before, text, after, kind: block.localName === "pre" ? "代码" : "表格" });
    }
  }
  return (body: string): BodyIssue[] => {
    if (!examples.length) return [];
    const saved = compact(body);
    // The two unique neighbours now touch and the example did not survive elsewhere.
    const lost = examples.filter(({ before, text, after }) => saved.includes(before + after)
      && saved.indexOf(before) === saved.lastIndexOf(before) && saved.indexOf(after) === saved.lastIndexOf(after)
      && !saved.includes(text));
    const kinds = [...new Set(lost.map(item => item.kind))];
    return kinds.length ? [{ kind: "truncated-body", message: `部分${kinds.join("和")}未能保留，请对照原文。` }] : [];
  };
}
