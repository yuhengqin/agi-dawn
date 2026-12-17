import { ADMIN_SESSION_ENDED } from "@agidawn/contracts/admin";
import { createContext, useContext, useLayoutEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Tone = "ok" | "error" | "info";
interface ToastAction {
  label: string;
  onClick: () => void;
}
interface Options {
  key?: string;
  duration?: number;
  public?: boolean;
  action?: ToastAction;
}
interface Item extends Options {
  id: number;
  text: string;
  tone: Tone;
  duration: number;
  expires: number;
}

let sequence = 0;
let update: ((change: (list: Item[]) => Item[]) => void) | undefined;

export function toast(text: string, tone: Tone = "ok", options: Options = {}) {
  const duration = options.duration ?? (tone === "error" ? 4000 : 2500);
  const item = { ...options, id: ++sequence, text, tone, duration, expires: Date.now() + duration };
  update?.(list => add(list, item));
}

export function dismissToast(key: string) {
  update?.(list => list.filter(item => item.key !== key));
}

function add(list: Item[], item: Item) {
  const rest = list.filter(old => !(item.key && old.key === item.key) && old.text !== item.text);
  const next = [item, ...rest];
  // Keep errors visible even when several unrelated successes arrive together.
  return next.sort((a, b) => Number(b.tone === "error") - Number(a.tone === "error")).slice(0, 2);
}

// A native modal makes the rest of the document inert, including its live regions.
const ModalTarget = createContext<((element: HTMLDivElement | null) => void) | null>(null);
export function ToastTarget() {
  return <div className="contents" ref={useContext(ModalTarget)} />;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [list, setList] = useState<Item[]>([]);
  useLayoutEffect(() => {
    update = setList;
    const clearPrivate = () => setList(previous => previous.filter(item => item.public));
    window.addEventListener(ADMIN_SESSION_ENDED, clearPrivate);
    window.addEventListener("pagehide", clearPrivate);
    return () => {
      update = undefined;
      window.removeEventListener(ADMIN_SESSION_ENDED, clearPrivate);
      window.removeEventListener("pagehide", clearPrivate);
    };
  }, []);
  useLayoutEffect(() => {
    if (!list.length) return;
    const delay = Math.min(...list.map(item => item.expires)) - Date.now();
    const expire = () => {
      const now = Date.now();
      setList(previous => previous.filter(item => item.expires > now));
    };
    // Several deadlines may have passed before React renders again.
    if (delay <= 0) return expire();
    const timer = window.setTimeout(expire, delay);
    return () => window.clearTimeout(timer);
  }, [list]);
  const stack = <div role="status" aria-label="操作提示" aria-live="polite" aria-atomic="false" className="toast-stack">
    {list.map(item => <div key={item.id} className="toast" data-tone={item.tone}
      data-interactive={item.action ? "true" : undefined}
      style={{ "--toast-duration": item.duration + "ms" } as CSSProperties}>
      {item.action ? <>
        <span>{item.text}</span>
        <button type="button" className="toast-action" onClick={() => {
          setList(previous => previous.filter(entry => entry.id !== item.id));
          item.action?.onClick();
        }}>{item.action.label}</button>
      </> : item.text}
    </div>)}
  </div>;
  return <ModalTarget.Provider value={setTarget}>
    {children}
    {target ? createPortal(stack, target) : stack}
  </ModalTarget.Provider>;
}
