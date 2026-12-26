"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CloudOff } from "lucide-react";
import { useOfflineQueueCore, OfflineQueuePanel, type OfflineTransport } from "@/components/modules/offline/offline-core";
import { tradeReadAction } from "@/lib/actions/trade";
import { newEntry, ownerKey, type SendOutcome } from "@/lib/offline/queue";
import { when } from "@/lib/trade/model";
import { OFFLINE_COMMANDS, type Pack } from "@/lib/trade/offline";
import { tr, type TradeLang } from "@/lib/trade/text";
import { OfflineCtx, dropPack, loadPack, savePack, type OfflineState } from "./offline-context";

/** Codes with which the database says no to the entry itself. Anything else means the answer is unknown, so the same entry is sent again. */
const REFUSED = ["23514", "22023", "42501", "P0002", "23505"];
const transport: OfflineTransport = { kind: "trade", send: async (entry): Promise<SendOutcome> => {
  const r = await fetch("/api/ims/command", { method: "POST", redirect: "manual", headers: { "content-type": "application/json" }, body: JSON.stringify({ command: entry.command, payload: entry.payload, requestId: entry.request_id }) });
  if (r.type === "opaqueredirect" || r.status === 401) return { kind: "retry", message: "Sign in again to send this." };
  const x = await r.json().catch(() => null) as { success: boolean; data?: unknown; error?: string; code?: string } | null;
  if (x?.success) return { kind: "applied", data: x.data }; return x?.code && REFUSED.includes(x.code) ? { kind: "conflict", message: x.error ?? "The server refused this entry." } : { kind: "retry", message: x?.error ?? "Waiting for a connection." };
} };
const PAGES = ["/ims/floor", "/ims/counter", "/ims/scan", "/ims/picking", "/ims/offline"], STALE = 10 * 60e3;
/** Asks the service worker to keep these pages with their scripts. Answers how many are kept, or null when this browser cannot. */
async function keepPages(urls: string[]): Promise<number | null> {
  if (!("serviceWorker" in navigator)) return null;
  try {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" }); const worker = (await navigator.serviceWorker.ready).active; if (!worker) return null;
    return await new Promise(resolve => { const c = new MessageChannel(), timer = setTimeout(() => resolve(null), 60000); c.port1.onmessage = e => { clearTimeout(timer); resolve(Number(e.data?.kept ?? 0)); }; worker.postMessage({ type: "keep-pages", urls }, [c.port2]); });
  } catch { return null; }
}

export function OfflineProvider({ unit, user, lang, children }: { unit: string; user: string; lang: TradeLang; children: ReactNode }) {
  const router = useRouter(), key = `${unit}:${user}`, flag = `ims-keep:${key}`, [down, setDown] = useState(false), [pack, setPack] = useState<Pack | null>(null), [kept, setKept] = useState(false), [busy, setBusy] = useState(false), [note, setNote] = useState(""), [device, setDevice] = useState("");
  const queue = useOfflineQueueCore("ims", user, transport, () => { setDown(false); router.refresh(); }), t = useCallback((s: string, v?: Record<string, string | number>) => tr(lang, s, v), [lang]), fetching = useRef(false);
  const refresh = useCallback(async (say: boolean) => {
    if (fetching.current) return; fetching.current = true; if (say) { setBusy(true); setNote(""); }
    try {
      const r = await tradeReadAction({ view: "offline.pack", params: { unit_id: unit } }); if (!r.success) { if (say) setNote(r.error); return; }
      const saved = await savePack(key, r.data); if (!saved) { if (say) setNote(t("This browser does not allow a copy to be kept.")); return; }
      setPack(r.data); try { localStorage.setItem(flag, "1"); } catch { /* storage blocked */ } setKept(true); void import("html5-qrcode").catch(() => undefined);
      const n = await keepPages([...PAGES, ...(r.data as Pack).open_docs.map(id => `/ims/documents/${id}`)]);
      if (say) setNote(n === null ? t("The copy is kept, but this browser cannot open pages without a connection.") : t("Ready. {n} pages and today's stock and prices are on this device.", { n }));
    } catch { if (say) setNote(t("No connection. Try again when you are online.")); } finally { fetching.current = false; setBusy(false); }
  }, [unit, key, flag, t]);
  useEffect(() => { let live = true; void (async () => {
    let on = false; try { on = localStorage.getItem(flag) === "1"; let d = localStorage.getItem("ims-device-tag"); if (!d) { d = Array.from(crypto.getRandomValues(new Uint8Array(3)), b => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 32]).join(""); localStorage.setItem("ims-device-tag", d); } if (live) setDevice(d); } catch { /* storage blocked */ }
    if (!on || !live) return; setKept(true); const p = await loadPack(key); if (!live) return; setPack(p); if (navigator.onLine && (!p || Date.now() - Date.parse(p.at) > STALE)) void refresh(false);
  })(); return () => { live = false; }; }, [flag, key, refresh]);
  useEffect(() => { const off = () => setDown(true), on = () => setDown(false); if (!navigator.onLine) off(); window.addEventListener("offline", off); window.addEventListener("online", on); return () => { window.removeEventListener("offline", off); window.removeEventListener("online", on); }; }, []);
  // The network can be up while the server is out of reach: ask until it answers.
  useEffect(() => { if (!down) return; const timer = setInterval(async () => { const ok = await fetch("/api/health/live", { cache: "no-store" }).then(r => r.ok, () => false); if (ok) { setDown(false); void queue.flush(); } }, 8000); return () => clearInterval(timer); }, [down, queue]);
  const forget = useCallback(async () => { await dropPack(key); try { localStorage.removeItem(flag); navigator.serviceWorker?.controller?.postMessage({ type: "clear-pages" }); } catch { /* nothing kept */ } setPack(null); setKept(false); setNote(t("The copy is removed from this device.")); }, [key, flag, t]);
  const adopt = queue.adopt, owner = ownerKey("ims", user);
  const value = useMemo<OfflineState>(() => ({ down, pack, waiting: queue.pending.length, device, lost: () => setDown(true), copy: { kept, busy, note, refresh: () => refresh(true), forget }, hold: async (command, payload, requestId) => {
    const what = [payload.slip_no, payload.scan, payload.location, payload.qty !== undefined ? `x ${payload.qty}` : ""].filter(x => typeof x === "string" && x).join(" ");
    await adopt([newEntry({ owner, kind: "trade", rpc: "trade_command", command, payload, label: `${t(OFFLINE_COMMANDS[command])}${what ? ` ${what}` : ""}`, requestId })]); } }), [down, pack, queue.pending.length, device, adopt, owner, t, kept, busy, note, refresh, forget]);
  return <OfflineCtx.Provider value={value}>
    {down ? <p role="status" className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-sm font-semibold text-amber-950 print:hidden"><CloudOff className="h-4 w-4" aria-hidden />{pack ? t("No connection. You can sell, scan, count, pick and verify; the rest waits. Stock and prices are from {at}.", { at: when(pack.at) }) : t("No connection. Nothing new can be opened until it returns.")}</p> : null}
    <div className="mb-3 empty:hidden print:hidden"><OfflineQueuePanel queue={down ? queue : { ...queue, online: true }} what={t("entries")} place={t("device")} lang={lang} /></div>
    {children}
  </OfflineCtx.Provider>;
}
