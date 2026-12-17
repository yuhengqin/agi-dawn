import { motion, MotionConfig } from "motion/react";
import { Suspense,useEffect,useMemo,useState } from "react";
import { SITE } from "@agidawn/site";
import { Await, Link, Outlet, useLocation, useNavigation, type ShouldRevalidateFunction } from "react-router";
import type { Route } from "./+types/layout";
import { RingMark } from "@agidawn/site/brand/Logo.tsx";
import { NavigationProgress } from "../../components/shell/Chrome";
import {ReaderPopover} from "../../components/ui/Popover";
import { ADMIN_SESSION_ENDED, type AdminMe, type AdminNavCounts } from "@agidawn/contracts/admin";
import { AdminRecord } from "../../features/admin/draft";
import { adminGet, adminRead } from "../../lib/admin.server";
import type { AdminNavEntry } from "../../modules";
import { webModules } from "../../site-modules";

export async function loader({ request }: Route.LoaderArgs) {
  const counts = adminGet<AdminNavCounts>(request, "/api/admin/nav-counts").catch((): AdminNavCounts => ({}));
  const me = await adminRead<AdminMe>(request, "/api/admin/me");
  // Reset the badge boundaries so a navigation transition never keeps the old page waiting on them.
  return { me, counts, countsKey: crypto.randomUUID() };
}

// Verify identity and update badges on every navigation/command; badges do not hold up the page.
export const shouldRevalidate: ShouldRevalidateFunction = () => true;

export const meta: Route.MetaFunction = () => [{ title: `${SITE.name} 后台` }, { name: "robots", content: "noindex, nofollow" }];

export const headers: Route.HeadersFunction = () => ({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "X-Accel-Buffering": "no" });

/** The admin navigation: the modules' own groups first, their content entries after 信源. */
const nav = (): Array<{ group: string; items: AdminNavEntry[] }> => [
  ...webModules().flatMap((m) => m.admin?.groups ?? []),
  {
    group: "内容",
    items: [
      { to: "/admin/content", label: "内容诊断" },
      { to: "/admin/sources", label: "信源", count: "sources", tone: "bad" },
      ...webModules().flatMap((m) => m.admin?.content ?? []),
      { to: "/admin/feedback", label: "反馈", count: "feedback", tone: "accent" },
    ],
  },
  {
    group: "系统",
    items: [
      { to: "/admin/runs", label: "运行", count: "runs", tone: "bad" },
      { to: "/admin/settings", label: "设置" },
      { to: "/admin/audit", label: "审计记录" },
    ],
  },
];

type Counts = Pick<Route.ComponentProps["loaderData"], "counts" | "countsKey">;

function NavCount({ counts, countsKey, name, className }: Counts & { name: string | undefined; className: string }) {
  if (!name) return null;
  return (
    <Suspense key={countsKey} fallback={null}>
      <Await resolve={counts} errorElement={null}>
        {(resolved: AdminNavCounts) => resolved[name] ? <span className={className}>{resolved[name]}</span> : null}
      </Await>
    </Suspense>
  );
}

function NavItem({ to, label, count, counts, countsKey, tone, active }: AdminNavEntry & Counts & {active: boolean}) {
  return (
    <Link to={to} aria-current={active ? "page" : undefined} className="group relative block">
      <span className={`relative flex items-center justify-between rounded-control px-3 py-[7px] text-[13.5px] transition-colors ${active ? "font-medium text-ink" : "text-ink-3 hover:text-ink"}`}>
        {active && <motion.span layoutId="admin-nav" className="absolute inset-0 rounded-control bg-surface shadow-sm ring-1 ring-line" transition={{ type: "spring", stiffness: 520, damping: 38 }} />}
        <span className="relative">{label}</span>
        <NavCount counts={counts} countsKey={countsKey} name={count} className={`num relative min-w-5 rounded-full px-1.5 text-center text-[11px] font-semibold leading-5 ${tone === "bad" ? "bg-hot text-bg" : "bg-accent-soft text-accent"}`} />
      </span>
    </Link>
  );
}

export default function AdminLayout({ loaderData }: Route.ComponentProps) {
  return <AdminRecord value={loaderData.me}>{me =>
    <Authenticated key={me.csrf} me={me} counts={loaderData.counts} countsKey={loaderData.countsKey} unavailable={!loaderData.me}/>
  }</AdminRecord>;
}

function Authenticated({me,counts,countsKey,unavailable}:Counts & {me:AdminMe;unavailable:boolean}) {
  const navigation = useNavigation();
  const location = useLocation();
  // Per-session navigation state lives only in this authenticated layout.
  const sessionViews = useMemo(()=>new Map<string,unknown>(),[me.csrf]);
  const [expired,setExpired]=useState(false);
  const expireSession=()=>{window.dispatchEvent(new Event(ADMIN_SESSION_ENDED));};
  useEffect(()=>{
    const abort=new AbortController();
    window.addEventListener(ADMIN_SESSION_ENDED, () => setExpired(true), {signal: abort.signal});
    const verify=async()=>{if(document.visibilityState==='hidden')return;try{const response=await fetch('/api/admin/me',{credentials:'same-origin',cache:'no-store',signal:abort.signal});if(response.status===401&&!abort.signal.aborted)expireSession();}catch{/* A temporary network failure does not assert a different identity. */}};
    window.addEventListener('focus',verify);window.addEventListener('pageshow',verify);document.addEventListener('visibilitychange',verify);
    return()=>{abort.abort();window.removeEventListener('focus',verify);window.removeEventListener('pageshow',verify);document.removeEventListener('visibilitychange',verify);};
  },[]);
  // Unmount private tools (including unsaved-navigation handlers) before replacing the document.
  useEffect(()=>{if(expired)window.location.replace('/admin/login?'+new URLSearchParams({reason:"expired",return:location.pathname+location.search}));},[expired,location.pathname,location.search]);
  if(expired)return <p role="alert" className="p-8">登录已失效，正在返回登录页。</p>;
  const groups = nav();
  const flat = groups.flatMap((g) => g.items);
  const pathname = location.pathname.toLowerCase().replace(/\/+$/, "");
  const activeTo = flat.reduce((best, {to}) => {
    const target = to.toLowerCase();
    return to.length > best.length && (pathname === target || pathname.startsWith(target + "/")) ? to : best;
  }, "");
  return (
    <MotionConfig reducedMotion="user"><div className="flex min-h-dvh bg-bg">
      <NavigationProgress active={navigation.state === "loading"} />
      <aside className="sticky top-0 hidden h-dvh w-[216px] shrink-0 flex-col border-r border-line bg-bg-sunk/50 px-3 py-4 lg:flex">
        <a href="/" className="mb-5 flex items-center gap-2 px-2">
          <RingMark className="size-6 text-accent" />
          <span className="text-[15px] font-semibold tracking-tight text-ink">{`${SITE.name} 后台`}</span>
        </a>
        <nav aria-label="后台导航" className="scrollbar-thin flex-1 space-y-4 overflow-y-auto">
          {groups.map((g) => (
            <div key={g.group}>
              <div className="mb-1 px-3 text-[11.5px] font-medium tracking-wide text-ink-4">{g.group}</div>
              <div className="space-y-0.5">
                {g.items.map((i) => (
                  <NavItem key={i.to} {...i} counts={counts} countsKey={countsKey} active={i.to === activeTo} />
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="mt-3 border-t border-line px-2 pt-3 text-[12.5px] text-ink-3">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate">{me.name}</span>
            {me.dev && <span className="rounded-mark bg-amber/15 px-1.5 text-[11px] font-medium text-amber">开发</span>}
          </div>
          <form method="post" action="/api/auth/logout" className="mt-1.5">
            <button type="submit" className="min-h-7 text-ink-3 hover:text-ink">退出登录</button>
          </form>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur lg:hidden">
          <div className="flex items-center gap-2 px-4 pt-3">
            <RingMark className="size-5 text-accent" />
            <span className="text-[14px] font-semibold text-ink">{`${SITE.name} 后台`}</span>
            {me.dev && <span className="rounded-mark bg-amber/15 px-1.5 text-[11px] font-medium text-amber">开发</span>}
            <ReaderPopover label="账号" className="relative ml-auto" panelClassName="admin-account-panel">
              <a href="/" className="flex min-h-11 items-center px-3">返回阅读站</a>
              <form method="post" action="/api/auth/logout"><button className="min-h-11 w-full px-3 text-left">退出登录</button></form>
            </ReaderPopover>
          </div>
          <nav className="no-scrollbar flex gap-1 overflow-x-auto px-3 py-2">
            {flat.map((i) => {
              const active = i.to === activeTo;
              return (
                <Link key={i.to} to={i.to} aria-current={active ? "page" : undefined} className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[13px] ${active ? "bg-ink text-bg" : "text-ink-3"}`}>
                  {i.label}
                  <NavCount counts={counts} countsKey={countsKey} name={i.count} className="num ml-1 text-[11px] opacity-70" />
                </Link>
              );
            })}
          </nav>
        </div>
        <main hidden={unavailable} className="min-w-0 flex-1">
          <Outlet context={{sessionViews,expireSession}} />
        </main>
      </div>
    </div></MotionConfig>
  );
}
