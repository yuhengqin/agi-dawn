import {useEffect,useRef,type ReactNode} from "react";
import {Link,useNavigate,type NavigateFunction} from "react-router";
import Markdown, {type Components} from "react-markdown";
import remarkGfm from "remark-gfm";
import {scrollBehavior} from "../../../apps/web/app/lib/motion.ts";
import "./notes.css";

interface MdNode {
  type: string;
  url?: string;
  value?: string;
  children?: MdNode[];
  data?: {hProperties?: Record<string, string>};
}

function extractPassageHash(node: MdNode): string | null {
  if (node.type !== "paragraph" || !Array.isArray(node.children) || !node.children.length) return null;
  let hash: string | null = null;
  for (const child of node.children) {
    if (child.type === "text") {
      const value = child.value ?? "";
      if (!hash) {
        if (!/^[\s—–-]*$/.test(value)) return null;
      } else if (!/^\s*$/.test(value)) {
        return null;
      }
    } else if (child.type === "link" && !hash) {
      const url = typeof child.url === "string" ? child.url.trim() : "";
      if (!url.startsWith("#passage-")) return null;
      hash = url;
    } else {
      return null;
    }
  }
  return hash;
}

function transformPassageQuotes(node: MdNode) {
  if (!Array.isArray(node.children)) return;
  let i = 0;
  while (i < node.children.length) {
    const child = node.children[i]!;
    transformPassageQuotes(child);
    if (child.type === "blockquote" && !child.data?.hProperties?.["data-passage-hash"] && i + 1 < node.children.length) {
      const nextHash = extractPassageHash(node.children[i + 1]!);
      if (nextHash) {
        child.data ??= {};
        child.data.hProperties ??= {};
        child.data.hProperties["data-passage-hash"] = nextHash;
        node.children.splice(i + 1, 1);
      }
    }
    i++;
  }
  if (node.type === "blockquote" && node.children.length >= 2 && !node.data?.hProperties?.["data-passage-hash"]) {
    const tailHash = extractPassageHash(node.children[node.children.length - 1]!);
    if (tailHash) {
      node.data ??= {};
      node.data.hProperties ??= {};
      node.data.hProperties["data-passage-hash"] = tailHash;
      node.children.pop();
    }
  }
}

const remarkPassageQuotes = () => (tree: MdNode) => {
  transformPassageQuotes(tree);
};

const H3 = ({children}: {children?: ReactNode}) => <h3>{children}</h3>;
const H4 = ({children}: {children?: ReactNode}) => <h4>{children}</h4>;
const H5 = ({children}: {children?: ReactNode}) => <h5>{children}</h5>;

function markdownComponents(navigate: NavigateFunction, onLocatePassage?: (hash: string) => void, articleHref?: string): Components {
  return {
    h1: H3,
    h2: H4,
    h3: H5,
    h4: H5,
    h5: H5,
    h6: H5,
    blockquote: ({children, node: _node, ...rest}) => {
      const passageHash = typeof (rest as Record<string, unknown>)["data-passage-hash"] === "string"
        ? String((rest as Record<string, unknown>)["data-passage-hash"])
        : undefined;
      if (passageHash && (onLocatePassage || articleHref)) {
        const triggerLocate = () => {
          if (onLocatePassage) onLocatePassage(passageHash);
          else if (articleHref) void navigate(articleHref + passageHash);
        };
        return (
          <blockquote
            className="note-passage-quote"
            data-passage-hash={passageHash}
            role="button"
            tabIndex={0}
            title="定位到原文"
            onClick={event => {
              if (event.target instanceof Element && event.target.closest("a, button, input")) return;
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
              if (!onLocatePassage && articleHref && (event.metaKey || event.ctrlKey)) {
                window.open(articleHref + passageHash, "_blank", "noopener,noreferrer");
                return;
              }
              triggerLocate();
            }}
            onKeyDown={event => {
              if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                triggerLocate();
              }
            }}
          >{children}</blockquote>
        );
      }
      return <blockquote>{children}</blockquote>;
    },
    a: ({href, children}) => {
      const safe = typeof href === "string" ? href.trim() : "";
      if (!safe) return <span>{children}</span>;
      if (safe.startsWith("#passage-")) {
        if (onLocatePassage) {
          return <a href={safe} className="note-passage-link" onClick={event => {
            event.preventDefault();
            onLocatePassage(safe);
          }}>{children}</a>;
        }
        if (articleHref) {
          return <Link to={articleHref + safe} className="note-passage-link">{children}</Link>;
        }
        return <a href={safe} className="note-passage-link">{children}</a>;
      }
      return <a href={safe} target="_blank" rel="noopener noreferrer">{children}</a>;
    },
    img: ({src, alt}) => {
      const safe = typeof src === "string" ? src.trim() : "";
      const label = alt?.trim() || safe || "无效链接";
      if (!safe) return <span>图片：{label}</span>;
      return <a href={safe} target="_blank" rel="noopener noreferrer">图片：{label}</a>;
    },
    table: ({children}) => <div className="note-table-wrap"><table>{children}</table></div>,
  };
}

const basePlugins = [remarkGfm];
const quotePlugins = [remarkGfm, remarkPassageQuotes];

/** Renders saved or drafted article notes safely as formatted Markdown without raw HTML. */
export default function NoteMarkdown({
  text,
  className = "",
  onLocatePassage,
  articleHref,
  highlightPassage,
}: {
  text: string;
  className?: string;
  onLocatePassage?: (hash: string) => void;
  articleHref?: string;
  highlightPassage?: {hash: string; tick: number} | null;
}) {
  const navigate = useNavigate();
  const rootRef = useRef<HTMLDivElement>(null);
  const lastHandledTickRef = useRef<number | null>(null);
  const canLocate = !!(onLocatePassage || articleHref);

  useEffect(() => {
    if (!highlightPassage || highlightPassage.tick === lastHandledTickRef.current) return;
    const root = rootRef.current;
    if (!root) return;
    const matches = root.querySelectorAll<HTMLElement>(`[data-passage-hash="${CSS.escape(highlightPassage.hash)}"]`);
    const target = matches[matches.length - 1];
    if (!target) return;
    lastHandledTickRef.current = highlightPassage.tick;
    target.scrollIntoView({behavior: scrollBehavior(), block: "nearest"});
    target.dataset.justAdded = "true";
    const timer = window.setTimeout(() => {
      delete target.dataset.justAdded;
    }, 1800);
    return () => {
      window.clearTimeout(timer);
      delete target.dataset.justAdded;
    };
  }, [highlightPassage, text]);

  return (
    <div ref={rootRef} className={className ? `prose reader-note ${className}` : "prose reader-note"}>
      <Markdown remarkPlugins={canLocate ? quotePlugins : basePlugins} components={markdownComponents(navigate, onLocatePassage, articleHref)}>{text}</Markdown>
    </div>
  );
}
