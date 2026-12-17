// Admin loaders read /api/admin/* with the visitor's own cookie; the web process holds no session.
import { data, redirect, redirectDocument } from "react-router";
import { API_BASE_URL } from "./api.server.ts";

function adminHeaders(request: Request) {
  return { accept: "application/json", cookie: request.headers.get("cookie") ?? "", "user-agent": request.headers.get("user-agent") ?? "" };
}

// Let the page recover in place on transport/validation errors. Authentication redirects and
// missing records must still unmount the editor.
export async function adminRead<T>(request: Request, path: string) {
  try {
    return await adminGet<T>(request, path);
  } catch (error) {
    if (error instanceof Response || request.signal.aborted) throw error;
    const status = (error as { init?: { status?: number } }).init?.status;
    if (status === 404 || status === 403 || status === 401) throw error;
    return null;
  }
}

export async function adminGet<T>(request: Request, path: string): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    headers: adminHeaders(request),
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
  });
  if (res.status === 401) {
    const url = new URL(request.url);
    // Return to the HTML page, including for React Router's trailing-slash /_.data form.
    const dataRequest = url.pathname.endsWith(".data");
    if (dataRequest) {
      url.pathname = url.pathname.replace(/\/_\.data$/, "/").replace(/\.data$/, "");
      url.searchParams.delete("_routes");
      url.searchParams.delete("index", "");
    }
    const query = new URLSearchParams({ return: url.pathname + url.search });
    // In-app navigation must unmount private editors before leaving the document.
    if (dataRequest && request.headers.get("sec-fetch-dest") === "empty") throw redirect(`/admin/login?reason=expired&${query}`);
    // Direct clients use the API's login flow, including automatic Feishu sign-in.
    throw redirectDocument(`/api/auth/login?${query}`);
  }
  if (res.status === 404) throw data({ message: "not_found" }, { status: 404 });
  if (!res.ok) {
    let detail = `api ${res.status}`;
    try {
      detail = ((await res.json()) as { detail?: string }).detail ?? detail;
    } catch {
      // not JSON
    }
    throw data({ message: detail }, { status: res.status >= 500 ? 503 : res.status });
  }
  return (await res.json()) as T;
}

/** Whether this request already carries an admin session (or the development stand-in). */
export async function adminSignedIn(request: Request): Promise<boolean> {
  const res = await fetch(`${API_BASE_URL}/api/admin/me`, {
    headers: adminHeaders(request),
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
  });
  return res.ok;
}
