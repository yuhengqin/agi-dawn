// Server-rendered content must be visible without JavaScript, and the first client render must match it.
// Entrance animations therefore only play, and lists only restore a saved state at once, for components
// mounted after hydration (client-side navigation, loaded-more content).
import { useEffect, useState } from "react";

let hydrated = false;

// React restores a textarea's initial text before refs and layout effects run. Keep the value
// on the original document's marked control, including input while hydration is scheduled.
const textareaDrafts = new WeakMap<HTMLTextAreaElement, string>();
function rememberInput(event: Event) {
  const field = event.target;
  if (field instanceof HTMLTextAreaElement && textareaDrafts.has(field)) textareaDrafts.set(field, field.value);
}

export function captureTextareaDraft() {
  const field = document.querySelector<HTMLTextAreaElement>("textarea[data-preserve-draft]");
  if (!field) return;
  textareaDrafts.set(field, field.value);
  document.addEventListener("input", rememberInput, true);
}

export function takeTextareaDraft(field: HTMLTextAreaElement): string {
  const value = textareaDrafts.get(field);
  if (value === undefined) return field.value;
  document.removeEventListener("input", rememberInput, true);
  textareaDrafts.delete(field);
  return value;
}

/** True once the page has hydrated: a component mounting now is not part of the server's HTML. */
export function isHydrated(): boolean {
  return hydrated;
}

/** True when this component mounted after the first hydration, so an entrance animation is safe. */
export function useEntrance(): boolean {
  const [entrance] = useState(isHydrated);
  return entrance;
}

export function useHydratedFlag() {
  useEffect(() => {
    hydrated = true;
  }, []);
}
