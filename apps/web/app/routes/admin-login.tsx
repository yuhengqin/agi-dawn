// Admin sign-in: the admin password (ADMIN_PASSWORD), and Feishu when it is configured. The form posts
// straight to the API, which sets the session cookie and sends the browser on.
import { ADMIN_SESSION_ENDED, safeAdminPath } from "@agidawn/contracts/admin";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/admin-login";
import { SITE } from "@agidawn/site";
import { apiGet } from "../lib/api.server";
import { adminSignedIn } from "../lib/admin.server";
import { Wordmark } from "@agidawn/site/brand/Logo.tsx";
import { buttonClass } from "../components/ui/Controls";

const ERRORS: Record<string, string> = {
  wrong: "密码不正确，请检查大小写后重试。",
  unset: "还没有设置管理员密码：在 .env 里设置 ADMIN_PASSWORD（至少 12 位），重启后再登录。",
  "too-many": "尝试次数太多，请 15 分钟后再试。",
};

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const returnTo = url.searchParams.get("return") ?? "/admin";
  const target = safeAdminPath(returnTo);
  // Already signed in: the sign-in page has nothing to offer; go where the visitor was headed.
  if (await adminSignedIn(request).catch(() => false)) throw redirect(target);
  const options = await apiGet<{ password: boolean; feishu: boolean }>("/api/auth/options", { signal: request.signal }).catch(() => ({ password: true, feishu: false }));
  return { returnTo: target, expired: url.searchParams.get("reason")==="expired", error: url.searchParams.get("error"), ...options };
}

export const meta: Route.MetaFunction = () => [{ title: `登录 · ${SITE.name} 后台` }, { name: "robots", content: "noindex, nofollow" }];

export const headers: Route.HeadersFunction = () => ({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });

export default function AdminLogin() {
  const { returnTo, expired, error, password, feishu } = useLoaderData<typeof loader>();
  const [visible,setVisible] = useState(false);
  const [pending,setPending]=useState(false);
  const submitting=useRef(false);
  // Loader redirects can keep the document and the previous session’s actionable messages alive.
  useLayoutEffect(()=>{
    if(expired)window.dispatchEvent(new Event(ADMIN_SESSION_ENDED));
  },[expired]);
  useEffect(()=>{
    const reset=()=>{submitting.current=false;setPending(false);};
    window.addEventListener("pageshow",reset);
    return ()=>window.removeEventListener("pageshow",reset);
  },[]);
  const message = error ? (ERRORS[error] ?? ERRORS.wrong) : !password ? ERRORS.unset : null;
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg px-4">
      <div className="w-full max-w-[360px]">
        <div className="flex items-center justify-center gap-2">
          <Wordmark size={28} className="text-ink" />
          <span className="text-[15px] font-semibold text-ink-3">后台</span>
        </div>
        <form method="post" action="/api/auth/password" className="card mt-8 p-6" aria-busy={pending}
          onSubmit={event=>{
            if(submitting.current){event.preventDefault();return;}
            submitting.current=true;
            setPending(true);
          }}>
          {expired&&<p role="status" className="mb-4 text-sm text-amber-ink">登录已失效，请重新登录。登录后会返回原页面。</p>}
          <input type="hidden" name="return" value={returnTo} />
          <label htmlFor="password" className="block text-[13px] font-medium text-ink-2">
            管理员密码
          </label>
          <div className="relative mt-2">
          <input
            id="password"
            name="password"
            type={visible?"text":"password"}
            aria-invalid={error==="wrong"||undefined} aria-describedby={message?"login-error":undefined}
            readOnly={pending} autoComplete="current-password"
            required
            autoFocus
            className="h-10 w-full pr-16 rounded-control border border-line-strong bg-surface px-4 text-[14px] text-ink outline-none transition-colors focus:border-accent"
          />
          <button type="button" className="absolute inset-y-0 right-0 px-3 text-sm text-accent" aria-label={visible?"隐藏密码":"显示密码"} onClick={()=>setVisible(v=>!v)}>{visible?"隐藏":"显示"}</button>
          </div>
          {message && (
            <p id="login-error" role="alert" className="mt-3 text-[12.5px] leading-relaxed text-hot">
              {message}
            </p>
          )}
          <button type="submit" disabled={pending} className={`${buttonClass("primary", "lg")} mt-5 w-full`}>
            {pending?"登录中…":"登录"}
          </button>
          {feishu && !pending && (
            <a href={`/api/auth/feishu?${new URLSearchParams({ return: returnTo })}`} className={`${buttonClass("secondary", "lg")} mt-3 w-full`}>
              用飞书登录
            </a>
          )}
        </form>
        <p className="mt-6 text-center text-[12px] text-ink-4">
          <a href="/" className="hover:text-ink-2">
            回到 {SITE.name}
          </a>
        </p>
      </div>
    </div>
  );
}
