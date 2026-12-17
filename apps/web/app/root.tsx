import {
  isRouteErrorResponse, Link, Links, Meta, Outlet, Scripts, ScrollRestoration, useLoaderData, useLocation, useNavigation, useRouteError, useRouteLoaderData,
  type ShouldRevalidateFunction,
} from "react-router";
import type { SiteMeta } from "@agidawn/contracts/site";
import { beijingDate } from "@agidawn/contracts/time";
import { SITE } from "@agidawn/site";
import { RingMark } from "@agidawn/site/brand/Logo.tsx";
import { useEffect, useState, type ReactNode } from "react";
import type { Route } from "./+types/root";
import "./app.css";
import { Sidebar } from "./components/shell/Sidebar";
import { ToastProvider } from "./components/ui/Toast";
import { InfoDialogs } from "./components/shell/InfoDialogs";
import { TabBar } from "./components/shell/TabBar";
import { PullToRefresh } from "./components/shell/PullToRefresh";
import { usePageTransition } from "./components/shell/transitions";
import { BackToTop, NavigationProgress } from "./components/shell/Chrome";
import { ThemeToggle } from "./components/shell/ThemeSwitch";
import { buttonClass } from "./components/ui/Controls";
import { NotFoundPage } from "./components/NotFoundPage";
import { getSidebarPreference, rememberPage, setSidebarPreference, APPEARANCE_BOOT_SCRIPT, SIDEBAR_BOOT_SCRIPT, useAppearanceSync, useSidebarPreference } from "./lib/local-state";
import { apiGet } from "./lib/api.server";
import { useHydratedFlag } from "./lib/hydration";
import { titled } from "./lib/seo";
import { webModules } from "./site-modules";
import type {ReaderPageData} from "./features/feed/reader.server";
import {ReaderQueryProvider} from "./features/feed/useReaderQuery";

export const links: Route.LinksFunction = () => [
  // The icon endpoints have a 30-day cache; new artwork gets a new browser cache key.
  { rel: "icon", href: "/favicon.ico?v=20261114", sizes: "any" },
  { rel: "icon", type: "image/png", href: "/icon.png?v=20261114" },
  { rel: "apple-touch-icon", href: "/apple-icon.png?v=20261114" },
  { rel: "manifest", href: "/manifest.webmanifest?v=20261114" },
];

/** The release rendering this document: once a newer one is deployed, a render error reloads the page (entry.client). */
export async function loader({ request }: Route.LoaderArgs) {
  const release = process.env.AGIDawn_RELEASE ?? null;
  const categoriesCollapsed=/(?:^|;\s*)reader_categories=closed(?:;|$)/.test(request.headers.get('cookie')??'');
  const [meta,categories]=await Promise.all([
    apiGet<SiteMeta>("/api/site/meta", {
      headers: Object.assign({}, ...webModules().map((m) => m.root?.documentHeaders?.(request) ?? {})),
      signal: request.signal,
    }).catch(()=>({changelogVersion:null})),
    apiGet<{items:ReaderPageData['categories']}>("/api/site/categories",{signal:request.signal}).catch(()=>({items:[]})),
  ]);
  return {...meta,release,categories:categories.items,categoriesCollapsed,documentDay:beijingDate(Date.now())};
}

export const shouldRevalidate: ShouldRevalidateFunction = () => false;

export function Layout({ children }: { children: React.ReactNode }) {
  const site = useRouteLoaderData<typeof loader>("root");
  const [documentRelease] = useState(site?.release ?? null);
  return (
    <html lang={SITE.locale} suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        {documentRelease && <meta name="agidawn-release" content={documentRelease} />}
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#faf9f6" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#15191f" />
        <meta name="apple-mobile-web-app-title" content={SITE.name} />
        <script dangerouslySetInnerHTML={{ __html: APPEARANCE_BOOT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_BOOT_SCRIPT }} />
        {webModules().map((m) => m.root?.bootScript && <script key={m.name} dangerouslySetInnerHTML={{ __html: m.root.bootScript }} />)}
        <Meta />
        <Links />
      </head>
      <body>
        <ToastProvider>{children}</ToastProvider>
        <ScrollRestoration getKey={(location) => location.key} />
        <Scripts />
      </body>
    </html>
  );
}

/** Only a page nobody matched falls back to this; every page names itself. */
export function meta({ error }: Route.MetaArgs) {
  if (!error) return [];
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return [{ title: titled(notFound ? "页面不存在" : "暂时无法加载") }, { name: "robots", content: "noindex" }];
}

/** Sidebar, main column and phone tab bar around a page (or an error). */
function SiteShell({ changelogVersion, children }: { changelogVersion: string | null; children: ReactNode }) {
  const navigation = useNavigation();
  const site=useRouteLoaderData<typeof loader>('root');
  const article=useRouteLoaderData('routes/item');
  const sidebarPref = useSidebarPreference();
  // The phone search and pull-to-refresh are client-side, mounted once the page is interactive.
  const [interactive, setInteractive] = useState(false);
  useEffect(() => setInteractive(true), []);
  return (
    <InfoDialogs><div className="site-shell flex min-h-dvh">
      <NavigationProgress active={navigation.state === "loading"} />
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-control focus:bg-surface focus:px-3 focus:py-2">
        跳到正文
      </a>
      <Sidebar
        changelogVersion={changelogVersion}
        categories={site?.categories ?? []}
        initiallyCategoriesCollapsed={site?.categoriesCollapsed ?? false}
        collapsed={sidebarPref.collapsed}
        width={sidebarPref.width}
        onToggle={() => {
          const current = getSidebarPreference();
          setSidebarPreference({ ...current, collapsed: !current.collapsed });
        }}
        onResize={(width) => {
          const current = getSidebarPreference();
          setSidebarPreference({ ...current, width });
        }}
      />
      {/* Phone shell (≤ 960px): each page's top bar (PhoneBar), one centred column, the tab bar below.
          Desktop: the page fills the main area up to the list width (--page-max-wide), centred beyond it. */}
      <main id="main" className="min-w-0 flex-1 pb-[calc(72px+env(safe-area-inset-bottom))] lg:px-7 lg:pb-[72px] lg:pt-6">
        <div className="mx-auto w-full max-w-[640px] pl-[var(--gutter-l)] pr-[var(--gutter-r)] lg:max-w-[var(--page-max-wide)] lg:px-0">
          {webModules().map((m) => m.root?.Top && <m.root.Top key={m.name} />)}
          {children}
        </div>
      </main>
      <TabBar changelogVersion={changelogVersion} />
      {interactive && <PullToRefresh />}
      {!article&&interactive&&<div className="floating-tools"><ThemeToggle/><BackToTop/></div>}
    </div></InfoDialogs>
  );
}

export default function App() {
  const meta = useLoaderData<typeof loader>();
  useHydratedFlag();
  useAppearanceSync();
  const { pathname, search } = useLocation();
  useEffect(() => rememberPage(pathname + search), [pathname, search]);
  usePageTransition();
  // iOS Safari only shows :active (pressed) styles once the document listens for touches.
  useEffect(() => {
    const noop = () => {};
    document.addEventListener("touchstart", noop, { passive: true });
    return () => document.removeEventListener("touchstart", noop);
  }, []);
  // The admin has its own chrome.
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return <Outlet />;
  return (
    <>
      <ReaderQueryProvider><SiteShell changelogVersion={meta.changelogVersion}>
        <Outlet />
      </SiteShell></ReaderQueryProvider>
      {webModules().map((m) => m.root?.Bottom && <m.root.Bottom key={m.name} />)}
    </>
  );
}

export function ErrorBoundary() {
  useAppearanceSync();
  const error = useRouteError();
  const site = useRouteLoaderData<typeof loader>("root");
  const { pathname, search, hash } = useLocation();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const notFound = status === 404;
  const body = notFound ? <NotFoundPage /> : (
    <div className="flex min-h-[70vh] items-center justify-center px-2 py-16">
      <div className="max-w-sm text-center">
        <RingMark className="mx-auto mb-5 size-10 text-accent" />
        <div className="mono text-[12px] text-ink-4">{status}</div>
        <h1 className="mt-1.5 text-[20px] font-bold text-ink">暂时无法加载</h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-3">
          页面暂时无法显示，请重新加载后再试。
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2.5">
          <Link reloadDocument to={pathname + search + hash} className={buttonClass("primary")}>
            重新加载
          </Link>
          <Link reloadDocument to="/" className={buttonClass("secondary")}>文章</Link>
        </div>
      </div>
    </div>
  );
  // Admin errors stay inside the admin's own chrome.
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return body;
  return <SiteShell changelogVersion={site?.changelogVersion ?? null}>{body}</SiteShell>;
}
