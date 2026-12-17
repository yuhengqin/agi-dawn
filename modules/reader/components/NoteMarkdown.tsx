import type {ReactNode} from "react";
import {Link} from "react-router";
import Markdown, {type Components} from "react-markdown";
import remarkGfm from "remark-gfm";
import "./notes.css";

const H3 = ({children}: {children?: ReactNode}) => <h3>{children}</h3>;
const H4 = ({children}: {children?: ReactNode}) => <h4>{children}</h4>;
const H5 = ({children}: {children?: ReactNode}) => <h5>{children}</h5>;

function markdownComponents(onLocatePassage?: (hash: string) => void, articleHref?: string): Components {
  return {
    h1: H3,
    h2: H4,
    h3: H5,
    h4: H5,
    h5: H5,
    h6: H5,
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

const plugins = [remarkGfm];

/** Renders saved or drafted article notes safely as formatted Markdown without raw HTML. */
export default function NoteMarkdown({text, className = "", onLocatePassage, articleHref}: {text: string; className?: string; onLocatePassage?: (hash: string) => void; articleHref?: string}) {
  return (
    <div className={className ? `prose reader-note ${className}` : "prose reader-note"}>
      <Markdown remarkPlugins={plugins} components={markdownComponents(onLocatePassage, articleHref)}>{text}</Markdown>
    </div>
  );
}
