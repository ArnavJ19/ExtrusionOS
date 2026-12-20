// Phase 16 (§49, unnecessary polling): run a refresh on an interval only while the page is visible. A tablet left on
// a background tab, or a screen that is switched off, stops asking the server; when the page is shown again a missed
// refresh runs at once, so the operator never looks at stale data. Returns the function that stops it.
export function visibleInterval(refresh: () => void, ms: number): () => void {
  if (typeof document === "undefined") { const timer = setInterval(refresh, ms); return () => clearInterval(timer); }
  let missed = false;
  const timer = setInterval(() => {
    if (document.visibilityState === "hidden") { missed = true; return; }
    refresh();
  }, ms);
  const onVisible = () => { if (document.visibilityState === "visible" && missed) { missed = false; refresh(); } };
  document.addEventListener("visibilitychange", onVisible);
  return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
}
