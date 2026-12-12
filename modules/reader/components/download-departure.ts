// Native logout keeps the document mounted while the server prepares its redirect.
export function onDownloadDeparture(cancel: () => void, onLogout: () => void) {
  const logout = (event: SubmitEvent) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== "post") return;
    const target = new URL(form.action);
    if (target.origin !== location.origin || target.pathname !== "/api/auth/logout") return;
    onLogout();
    cancel();
  };
  document.addEventListener("submit", logout, true);
  window.addEventListener("pagehide", cancel);
  return () => {
    document.removeEventListener("submit", logout, true);
    window.removeEventListener("pagehide", cancel);
  };
}
