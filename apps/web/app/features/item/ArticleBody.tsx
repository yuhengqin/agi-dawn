// An article body as the server sent it (sanitised HTML, in the first HTML response), enhanced after
// hydration: code blocks get a head with the language and a copy button and are coloured on demand,
// and pictures that are not links open in the viewer, stepping through the body's pictures.
import { Suspense, lazy, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LightboxImage } from "../../components/ui/Lightbox";
import { IconCheck, IconChevronDown, IconCopy } from "../../components/icons";
import { copyText } from "../../lib/clipboard";
import { declaredLanguage, isPlainLanguage, languageLabel } from "./code-language";
import katexCssUrl from "katex/dist/katex.min.css?url";
import "lxgw-wenkai-screen-webfont/lxgwwenkaigbscreenr.css";

const LazyLightbox = lazy(() => import("../../components/ui/Lightbox").then((m) => ({ default: m.Lightbox })));

/** Pictures worth enlarging: not inside a link, not tiny icons. */
function canZoom(img: HTMLImageElement): boolean {
  return !(img.complete&&!img.naturalWidth) && img.dataset.readerInline !== 'true' && !img.closest("a") && !(img.naturalWidth && img.naturalWidth < 120);
}

function zoomable(root: HTMLElement): HTMLImageElement[] {
  return [...root.querySelectorAll<HTMLImageElement>("img")].filter(canZoom);
}

interface CodeControls {
  id: string;
  source: string;
  body: HTMLElement;
  tools: HTMLElement;
}

function CodeBlockTools({ source, body, tools }: CodeControls) {
  const [collapsed, setCollapsed] = useState(body.hidden);
  const [wrapped,setWrapped]=useState(body.dataset.wrap==='true');
  const [state,setState]=useState<"idle"|"copying"|"copied"|"failed">("idle");
  useEffect(()=>{
    if(state!=="copied")return;
    const timer=window.setTimeout(()=>setState("idle"),1800);
    return ()=>window.clearTimeout(timer);
  },[state]);
  const copy = async () => {
    if(state==="copying")return;
    setState("copying");
    try { await copyText(source);setState("copied"); }
    catch {
      if(!body.isConnected)return;
      body.hidden=false;setCollapsed(false);setState("failed");
    }
  };
  return <>
    <button type="button" className="code-block-wrap" aria-label="代码自动换行" aria-pressed={wrapped} onClick={()=>{body.dataset.wrap=String(!wrapped);setWrapped(!wrapped);}}>换行</button>
    <button type="button" className="code-block-toggle" aria-label={collapsed ? "展开代码" : "折叠代码"} aria-expanded={!collapsed} aria-controls={body.id}
      onClick={() => { body.hidden = !collapsed; setCollapsed(!collapsed); }}><IconChevronDown size={16}/></button>
    <button type="button" className="code-block-copy" aria-label={state==="copied"?"代码已复制":"复制代码"}
      aria-busy={state==="copying"} onClick={() => void copy()}>
      {state==="copied"?<IconCheck size={16} className="copy-success"/>:<IconCopy size={16}/>}
    </button>
    <span role="status" className="sr-only">{state==="copied"?"代码已复制":""}</span>
    {state==="failed"&&createPortal(<span role="alert" className="w-full pb-2 text-hot">复制失败，请选中代码手动复制。</span>,tools.parentElement!)}
  </>;
}

function enhanceCode(root: HTMLElement, prefix: string): { controls: CodeControls[]; dispose: () => void } {
  const blocks = [...root.querySelectorAll<HTMLPreElement>("pre")].filter((pre) => pre.textContent?.trim());
  const controls: CodeControls[] = [];
  if (!blocks.length) return { controls, dispose: () => {} };
  let disposed = false;
  let highlighter: Promise<typeof import("./highlight")> | undefined;
  const pending = new Map<Element, { code: HTMLElement; source: string; label: HTMLElement; language: string | undefined }>();
  // Plain code and copying are available immediately. Colour only code near the reader, and
  // download the language parser only when there is something there to colour.
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const block = pending.get(entry.target);
      if (!block) continue;
      pending.delete(entry.target);
      observer.unobserve(entry.target);
      colour(block.code, block.source, block.label, block.language);
    }
  }, { rootMargin: "200px 0px" });
  const observe = (pre: HTMLPreElement, code: HTMLElement, source: string, label: HTMLElement, language: string | undefined) => {
    pending.set(pre, { code, source, label, language });
    observer.observe(pre);
  };
  for (const [index, pre] of blocks.entries()) {
    const code = pre.querySelector("code") ?? pre;
    const source = code.textContent ?? "";
    const language = declaredLanguage(pre);
    const prompt = pre.dataset.codeKind === "prompt";
    const wrapped = pre.closest<HTMLElement>(".code-block");
    if (wrapped) {
      // Enhanced by an earlier run of this effect: only the colours may still be missing.
      const label = wrapped.querySelector<HTMLElement>(".code-block-label");
      const body = wrapped.querySelector<HTMLElement>(".code-block-body")!;
      controls.push({ id: body.id, source, body, tools: wrapped.querySelector<HTMLElement>(".code-block-actions")! });
      if (!prompt && !isPlainLanguage(language) && !code.classList.contains("hljs") && label) observe(pre, code, source, label, language);
      continue;
    }
    const shell = document.createElement("div");
    shell.className = "code-block";
    const head = document.createElement("div");
    head.className = "code-block-head";
    const identity = document.createElement("span");
    identity.className = "code-block-identity";
    const dots = document.createElement("span");
    dots.className = "code-block-dots";
    dots.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i++) dots.append(document.createElement("i"));
    const label = document.createElement("span");
    label.className = "code-block-label";
    label.textContent = prompt ? `提示词${language ? " · " + languageLabel(language) : ""}` : language ? languageLabel(language) : "代码";
    const tools = document.createElement("span");
    tools.className = "code-block-actions";
    identity.append(dots, label);
    head.append(identity, tools);
    const body = document.createElement("div");
    body.className = "code-block-body";
    body.dataset.wrap=String(prompt||isPlainLanguage(language));
    body.id = `${prefix}-code-${index}`;
    const gutter = document.createElement("span");
    gutter.className = "code-block-lines";
    gutter.setAttribute("aria-hidden", "true");
    const count = source.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").length;
    gutter.textContent = Array.from({ length: count }, (_, i) => String(i + 1).padStart(2, "0")).join("\n");
    pre.parentNode?.insertBefore(shell, pre);
    body.append(gutter, pre);
    shell.append(head, body);
    controls.push({ id: body.id, source, body, tools });
    if (!prompt && !isPlainLanguage(language)) observe(pre, code, source, label, language);
  }
  function colour(code: HTMLElement, source: string, label: HTMLElement, language: string | undefined) {
    void (highlighter ??= import("./highlight"))
      .then(({ highlightCode }) => {
        if (disposed || !code.isConnected || code.classList.contains("hljs")) return;
        const coloured = highlightCode(source, language);
        if (!coloured) return;
        // highlight.js escapes the text it is given; its output is only that text and its own spans.
        code.innerHTML = coloured.html;
        code.classList.add("hljs");
        if (!language) label.textContent = coloured.label;
      })
      .catch(() => {});
  }
  return { controls, dispose: () => {
    disposed = true;
    observer.disconnect();
    pending.clear();
  } };
}

export function ArticleBody({ html }: { html: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const prefix = useId();
  const hasKatex = html.includes('data-reader-math="katex"');
  const [codeControls, setCodeControls] = useState<CodeControls[]>([]);
  const [images, setImages] = useState<LightboxImage[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [lightboxLoaded, setLightboxLoaded] = useState(false);
  // Toolbars change the body's height: install them before history scroll restoration.
  // Highlighting still runs only when a code block approaches the viewport.
  useLayoutEffect(() => {
    if (!ref.current) return;
    const enhanced = enhanceCode(ref.current, prefix);
    setCodeControls(enhanced.controls);
    return enhanced.dispose;
  }, [html, prefix]);
  useEffect(() => {
    setOpen(null);
    const root = ref.current;
    if (!root) return;
    for (const anchor of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      if (anchor.closest("pre")) continue;
      const raw = anchor.getAttribute("href")?.trim();
      if (!raw || raw.startsWith("#")) continue;
      let parsed: URL;
      try {
        parsed = new URL(anchor.href, window.location.href);
      } catch {
        continue;
      }
      if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin !== window.location.origin) {
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
      }
    }
  }, [html]);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const mark = (img: HTMLImageElement) => {
      // Older snapshots did not retain SVG legends' inline identity; their saved dimensions still do.
      if(img.closest('figure span')&&img.parentElement?.textContent?.trim()&&img.naturalWidth>0&&img.naturalHeight>0&&Math.max(img.naturalWidth,img.naturalHeight)<=32)img.dataset.readerInline='true';
      if (canZoom(img)) {
        img.classList.add("zoomable");
        img.tabIndex = 0;
        img.setAttribute("role", "button");
        img.setAttribute("aria-label", img.alt ? `查看大图：${img.alt}` : "查看大图");
      } else if (img.classList.contains("zoomable")) {
        img.classList.remove("zoomable");
        img.removeAttribute("tabindex");
        img.removeAttribute("role");
        img.removeAttribute("aria-label");
      }
    };
    const retries=new Map<HTMLImageElement,HTMLButtonElement>();
    function failed(img:HTMLImageElement){
      mark(img);
      const src=img.getAttribute("src");
      if(!src)return;
      let button=retries.get(img);
      if(!button){
        button=document.createElement("button");
        button.type="button";
        button.className="my-2 min-h-9 rounded-control border border-line bg-surface px-3 text-sm text-accent";
        button.onclick=()=>{
          if(!button||button.disabled||img.getAttribute("src")!==src)return;
          button.disabled=true;
          button.textContent="正在重试图片…";
          img.loading="eager";
          img.src=src;
        };
        (img.closest("a")??img.closest("picture")??img).after(button);
        retries.set(img,button);
      }
      button.disabled=false;
      button.textContent="图片加载失败，重试";
      button.setAttribute("aria-label","重试加载图片"+(img.alt?" "+img.alt:""));
    }
    for (const img of root.querySelectorAll("img")) {
      if(img.complete&&!img.naturalWidth)failed(img);else mark(img);
    }
    const onError=(event:Event)=>{
      if(event.target instanceof HTMLImageElement)failed(event.target);
    };
    const onLoad = (e: Event) => {
      if (!(e.target instanceof HTMLImageElement))return;
      mark(e.target);
      retries.get(e.target)?.remove();
      retries.delete(e.target);
    };
    const showImage = (e: MouseEvent | KeyboardEvent) => {
      const img = e.target instanceof HTMLImageElement ? e.target : null;
      if (!img || !img.classList.contains("zoomable")) return;
      const list = zoomable(root);
      const index = list.indexOf(img);
      if (index < 0) return;
      e.preventDefault();
      e.stopPropagation();
      opener.current = img;
      setLightboxLoaded(true);
      setImages(list.map((i) => ({
        src: i.src,
        alt: i.alt,
        caption: i.closest("figure")?.querySelector("figcaption")?.textContent?.trim() || null,
        source: i,
      })));
      setOpen(index);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") showImage(e);
    };
    root.addEventListener("error",onError,true);
    root.addEventListener("load", onLoad, true);
    root.addEventListener("click", showImage);
    root.addEventListener("keydown", onKeyDown);
    return () => {
      for(const button of retries.values())button.remove();
      root.removeEventListener("error",onError,true);
      root.removeEventListener("load", onLoad, true);
      root.removeEventListener("click", showImage);
      root.removeEventListener("keydown", onKeyDown);
    };
  }, [html]);
  return (
    <>
      {hasKatex && <link rel="stylesheet" href={katexCssUrl} precedence="default" />}
      <div ref={ref} className="prose article-prose" dangerouslySetInnerHTML={{ __html: html }} />
      {codeControls.map(control => createPortal(<CodeBlockTools {...control}/>, control.tools, control.id))}
      {lightboxLoaded && <Suspense fallback={null}><LazyLightbox images={images} index={open} onIndex={setOpen} onClose={() => setOpen(null)} returnFocus={opener} /></Suspense>}
    </>
  );
}
