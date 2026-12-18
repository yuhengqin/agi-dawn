import { ADMIN_SESSION_ENDED } from "@agidawn/contracts/admin";
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { IconCheck, IconClose, IconInfo, IconSpinner, IconWarning } from "../icons";

type Tone = "ok" | "error" | "info" | "warning";
export interface ToastResult {
  action?: Options["action"];
  text: string;
  tone?: Tone;
  link?: { label: string; to: string };
}
type ToastAsyncAction = {
  label: string;
  pending: string;
  run: (signal: AbortSignal) => ToastResult | Promise<ToastResult>;
  failure: string;
};
type ToastInstantAction = {
  label: string;
  onClick: () => void;
};
interface Options {
  key?: string;
  duration?: number;
  icon?: typeof IconCheck;
  public?: boolean;
  action?: ToastAsyncAction | ToastInstantAction;
  link?: ToastResult["link"];
}
interface Item extends Options {
  id: number;
  text: string;
  tone: Tone;
  duration: number;
  busy?: boolean;
}

let sequence = 0;
let update: ((change: (list: Item[]) => Item[]) => void) | undefined;
const interactive = (item: Options) => !!(item.action || item.link);
const priority = (item: Item) => item.busy ? 4 : interactive(item) ? 3 : item.tone === "error" ? 2 : item.tone === "warning" ? 1 : 0;

export function toast(text: string, tone: Tone = "ok", options: Options = {}) {
  const duration = options.duration ?? (interactive(options) ? 8000 : tone === "error" || tone === "warning" ? 4000 : 2500);
  const item = { ...options, id: ++sequence, text, tone, duration };
  update?.(list => {
    const rest = list.filter(old => options.key ? old.key !== options.key : old.key || old.text !== text);
    return [item, ...rest].sort((a,b) => priority(b) - priority(a)).slice(0,2);
  });
}

export function dismissToast(key: string) {
  update?.(list => list.filter(item => item.key !== key));
}

// A native modal makes the rest of the document inert, including its live regions.
const ModalTarget = createContext<((element: HTMLDivElement | null) => void) | null>(null);
export function ToastTarget() {
  return <div className="contents" ref={useContext(ModalTarget)} />;
}

function Notification({item, invoke, close}: {item: Item; invoke: ()=>void; close: ()=>void}) {
  const root = useRef<HTMLDivElement>(null);
  const [hover,setHover] = useState(false), [focus,setFocus] = useState(false);
  const remaining = useRef(item.duration);
  const controls = !item.busy && interactive(item);
  // Plain messages let clicks through, so observe the pointer without making them a hit target.
  useLayoutEffect(() => {
    if (controls || item.busy) return;
    const move = (event: PointerEvent) => {
      const rect = root.current?.getBoundingClientRect();
      setHover(!!rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom);
    };
    window.addEventListener("pointermove",move);
    return () => window.removeEventListener("pointermove",move);
  },[controls,item.busy]);
  useLayoutEffect(() => {
    if (item.busy || hover || focus) return;
    const start = Date.now(), timer = window.setTimeout(close, remaining.current);
    return () => { window.clearTimeout(timer); remaining.current -= Date.now() - start; };
  },[item.busy,hover,focus,close]);
  const icons = { ok: item.icon ?? IconCheck, info: IconInfo, warning: IconWarning, error: IconClose };
  const Icon = item.busy ? IconSpinner : icons[item.tone];
  return <div ref={root} className="toast" data-tone={item.tone} data-controls={controls || undefined}
    onPointerEnter={()=>setHover(true)} onPointerLeave={()=>setHover(false)}
    onFocus={()=>setFocus(true)} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))setFocus(false);}}>
    <Icon size={18}/><span>{item.text}</span>
    {controls && <>
      {item.action && <button type="button" onClick={invoke}>{item.action.label}</button>}
      {item.link && <Link to={item.link.to} onClick={close}>{item.link.label}</Link>}
      <button type="button" aria-label="关闭提示" onClick={close}><IconClose size={16}/></button>
    </>}
  </div>;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [list, setList] = useState<Item[]>([]);
  const running = useRef(new Map<number,AbortController>());
  useLayoutEffect(() => {
    update = setList;
    const clearPrivate = () => {
      for (const request of running.current.values()) request.abort();
      running.current.clear();
      setList(previous => previous.filter(item => item.public && !item.busy));
    };
    window.addEventListener(ADMIN_SESSION_ENDED, clearPrivate);
    window.addEventListener("pagehide", clearPrivate);
    return () => {
      update = undefined;
      for (const request of running.current.values()) request.abort();
      window.removeEventListener(ADMIN_SESSION_ENDED, clearPrivate);
      window.removeEventListener("pagehide", clearPrivate);
    };
  }, []);
  const close = (id:number) => setList(items=>items.filter(item=>item.id!==id));
  async function invoke(item: Item) {
    if (!item.action || running.current.has(item.id)) return;
    if ("onClick" in item.action) {
      close(item.id);
      item.action.onClick();
      return;
    }
    const request = new AbortController();
    running.current.set(item.id, request);
    const replace = (next:Item) => setList(items=>items.map(old=>old.id===item.id?next:old));
    replace({...item,busy:true,tone:"info",text:item.action.pending});
    try {
      const result = await item.action.run(request.signal);
      if (!request.signal.aborted) replace({...result, id:++sequence, key:item.key, public:item.public,
        tone:result.tone??"ok", duration:interactive(result)?8000:result.tone?6000:2500});
    } catch {
      if (!request.signal.aborted) replace({...item, id:++sequence, busy:false, tone:"error", text:item.action.failure,
        action:{...item.action,label:"重试"},duration:8000});
    } finally {
      running.current.delete(item.id);
    }
  }
  const stack = <div role="status" aria-label="操作提示" aria-live="polite" aria-atomic="false" className="toast-stack">
    {list.map(item => <Notification key={item.id} item={item} invoke={()=>void invoke(item)} close={()=>close(item.id)}/>)}
  </div>;
  return <ModalTarget.Provider value={setTarget}>
    {children}
    {target ? createPortal(stack, target) : stack}
  </ModalTarget.Provider>;
}
