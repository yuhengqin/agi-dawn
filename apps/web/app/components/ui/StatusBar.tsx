import type { ReactNode } from "react";
import { IconInfo, IconWarning } from "../icons";

export function StatusBar({ children, error=false, id }: { children:ReactNode; error?:boolean; id?:string }) {
  const Icon=error?IconWarning:IconInfo;
  return <div id={id} role={error?"alert":"status"}
    className={"my-2 flex min-w-0 items-start gap-2 rounded-control border border-line bg-bg-sunk px-3 py-2 text-sm leading-relaxed [overflow-wrap:anywhere] "+(error?"text-hot":"text-ink-2")}>
    <Icon size={16} className="mt-1 shrink-0"/>
    <div className="min-w-0">{children}</div>
  </div>;
}
