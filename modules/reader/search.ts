import type {Db} from "@agidawn/backend/db";
import {storedMaterials} from "@agidawn/backend/content/capture";
import {materialRepresentationHash} from "@agidawn/backend/modules";
import {collapseWhitespace,escapeXml,truncate} from "@agidawn/backend/lib/text";
import {Marked} from "marked";
import * as cheerio from "cheerio";
import type {LibraryMatch} from "./contracts.ts";

export interface LibraryRow {
  id:string;title:string;source:string;summary:string|null;note:string|null;discovered_at:Date;cursor_at:string;note_at:string|null;note_updated_at:Date|null;
  published_at:Date|null;body_status:string;
  annotation_count:number;annotation_updated_at:Date|null;
  visibility:string|null;category:string|null;tags:string[]|null;classification_version:number;starred:boolean|null;status:"to-read"|"reading"|"read"|null;version:number|null;updated_at:Date|null;
}
function bodyText(html:string){
  const $=cheerio.load(html,null,false);
  $("script,style,noscript").remove();$("br,hr").replaceWith("\n");
  // Syntax highlighting and emphasis may split a word across inline elements.
  $("address,article,aside,blockquote,caption,dd,details,div,dl,dt,fieldset,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,li,main,nav,ol,p,pre,section,summary,table,tbody,td,tfoot,th,thead,tr,ul").prepend("\n").append("\n");
  return collapseWhitespace($.root().text());
}
function snippet(text:string,words:string[]){
  const lower=text.toLowerCase(),at=Math.min(...words.map(word=>lower.indexOf(word)).filter(at=>at>=0));
  const chars=[...text],start=Math.max(0,[...text.slice(0,at)].length-45),prefix=start>0?"…":"",room=160-prefix.length;
  const suffix=chars.length-start>room?"…":"";
  return prefix+chars.slice(start,start+room-suffix.length).join("")+suffix;
}
// Match NoteMarkdown: raw HTML remains literal text and images are represented by their label.
const noteMarkdown=new Marked({gfm:true,renderer:{
  html:({text})=>escapeXml(text),
  image:({text,href})=>escapeXml("图片："+(text.trim()||href)),
}});
// Parse only the returned page. A private search can also match a URL or literal Markdown syntax.
export function notePreview(note:string,words:string[]){
  const visible=bodyText(noteMarkdown.parse(note,{async:false}));
  const lower=visible.toLowerCase(),matched=words.filter(word=>lower.includes(word));
  return {
    snippet:truncate(visible,160),
    hit:matched.length?snippet(visible,matched):"关键词位于链接地址或标记中，可编辑笔记查看原文。",
  };
}
/** No public projection/index supplies private body text; only an exact current saved capture may match. */
export async function searchLibraryBatch(db:Db,rows:LibraryRow[],words:string[]):Promise<Map<string,LibraryMatch[]>>{
  const captures=await storedMaterials(db,rows.map(row=>row.id));
  const hashes=new Map(captures.map(capture=>[capture.articleId,materialRepresentationHash(capture)]));
  const snapshots=captures.length?await db`SELECT article_id,body_revision,representation_hash FROM reader_snapshots
    WHERE article_id=ANY(${captures.map(c=>c.articleId)}::text[]) AND representation_hash=ANY(${[...hashes.values()]}::text[])`:[];
  const bodies=new Map(captures.filter(capture=>snapshots.some(s=>s.article_id===capture.articleId&&s.body_revision===capture.bodyRevision&&s.representation_hash===hashes.get(capture.articleId)))
    .map(capture=>[capture.articleId,bodyText(capture.bodyHtml)]));
  const annotated=rows.filter(row=>row.annotation_count>0).map(row=>row.id);
  type Field=[LibraryMatch["field"],string];
  const excerpts=new Map<string,Field[]>();
  if(annotated.length){
    const marks=await db<{article_id:string;quote:string;note:string}[]>`SELECT article_id,quote,note FROM reader_annotations
      WHERE article_id=ANY(${annotated}::text[]) ORDER BY article_id,body_key,start_offset,end_offset`;
    for(const mark of marks){
      const fields=excerpts.get(mark.article_id)??[];
      fields.push(["excerpt",mark.quote],["annotation",mark.note]);excerpts.set(mark.article_id,fields);
    }
  }
  const matches=new Map<string,LibraryMatch[]>();
  for(const row of rows){
    const fields:Field[]=[["title",row.title],["summary",row.summary??""],["body",bodies.get(row.id)??""],["note",row.note??""],...(excerpts.get(row.id)??[])];
    const hits=new Map<LibraryMatch["field"],LibraryMatch>(),found=new Set<string>();
    for(const [field,value] of fields){
      const text=collapseWhitespace(value),lower=text.toLowerCase(),matched=words.filter(word=>lower.includes(word));
      if(matched.length&&!hits.has(field))hits.set(field,{field,snippet:snippet(text,matched)});
      for(const word of matched)found.add(word);
    }
    if(words.every(word=>found.has(word)))matches.set(row.id,[...hits.values()]);
  }
  return matches;
}
