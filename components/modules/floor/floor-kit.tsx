"use client";

// FS-33 shop-floor mode: the shared pieces of every floor screen — big buttons (at least 64 px), a number pad instead
// of the keyboard, colour and sound feedback, the bright-light theme, a QR scanner for choosing instead of searching,
// and (FS-35) labels that show both languages in "Both" mode. Every write goes through the Autopilot gateway, which
// re-checks it in the database.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { autopilotAction, type ApResult } from "@/lib/actions/autopilot";
import type { FloorCommand } from "@/lib/floor/shop-floor";

export function floorCall<T = unknown>(command: FloorCommand, payload: Record<string, unknown> = {}): Promise<ApResult<T>> {
  return autopilotAction("ap_floor", command, payload) as Promise<ApResult<T>>;
}

// ------------------------------------------------------------------------------------------------ colour and sound
/** A short tone and a vibration: rising for success, low double buzz for a refusal. Silent where the browser blocks it. */
export function signal(kind: "ok" | "fail" | "queued") {
  try { navigator.vibrate?.(kind === "fail" ? [80, 60, 80] : kind === "queued" ? [40] : [30]); } catch { /* no vibration motor */ }
  try {
    const Ctx = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx(), gain = ctx.createGain(); gain.connect(ctx.destination); gain.gain.value = 0.08;
    const tones = kind === "ok" ? [660, 990] : kind === "queued" ? [520] : [220, 180];
    tones.forEach((hz, n) => { const o = ctx.createOscillator(); o.type = "square"; o.frequency.value = hz; o.connect(gain); o.start(ctx.currentTime + n * 0.12); o.stop(ctx.currentTime + n * 0.12 + 0.1); });
    setTimeout(() => { void ctx.close(); }, 600);
  } catch { /* audio blocked */ }
}

export function Flash({ tone, children }: { tone: "ok" | "fail" | "info" | "queued"; children: ReactNode }) {
  const cls = tone === "ok" ? "border-emerald-600 bg-emerald-50 text-emerald-950" : tone === "fail" ? "border-rose-600 bg-rose-50 text-rose-950"
    : tone === "queued" ? "border-amber-500 bg-amber-50 text-amber-950" : "border-sky-500 bg-sky-50 text-sky-950";
  return <p role={tone === "fail" ? "alert" : "status"} className={`floor-flash rounded-2xl border-2 p-4 text-lg font-bold ${cls}`}>{children}</p>;
}

// ------------------------------------------------------------------------------------------------ labels
export function Bi({ main, other, start = false }: { main: string; other: string | null; start?: boolean }) {
  return <span className={`inline-flex flex-col leading-tight ${start ? "items-start text-left" : "items-center"}`}><span>{main}</span>{other ? <span className="mt-0.5 text-[0.7em] font-semibold opacity-75">{other}</span> : null}</span>;
}

export function BigButton({ children, onClick, tone = "dark", disabled, type = "button", className = "", ariaLabel, pressed }: {
  children: ReactNode; onClick?: () => void; tone?: "dark" | "light" | "amber" | "red" | "green" | "blue"; disabled?: boolean; type?: "button" | "submit"; className?: string; ariaLabel?: string; pressed?: boolean;
}) {
  const tones = { dark: "bg-slate-950 text-white", light: "border-2 border-slate-300 bg-white text-slate-950", amber: "bg-amber-500 text-slate-950", red: "bg-rose-600 text-white",
    green: "bg-emerald-600 text-white", blue: "bg-sky-700 text-white" };
  return <button type={type} aria-label={ariaLabel} aria-pressed={pressed} disabled={disabled} onClick={onClick}
    className={`floor-btn flex min-h-16 w-full items-center justify-center rounded-2xl px-4 py-3 text-center text-lg font-black shadow-sm transition active:scale-[0.98] disabled:opacity-50 ${tones[tone]} ${pressed ? "ring-4 ring-amber-400" : ""} ${className}`}>{children}</button>;
}

// ------------------------------------------------------------------------------------------------ number pad
export function NumberPad({ value, onChange, max = 6, masked = false, label }: { value: string; onChange: (next: string) => void; max?: number; masked?: boolean; label: string }) {
  const press = (d: string) => { if (value.length < max) onChange(value + d); };
  return <div className="space-y-3">
    <p aria-label={label} aria-live="polite" className="flex min-h-16 items-center justify-center rounded-2xl border-2 border-slate-300 bg-white text-4xl font-black tracking-[0.4em] tabular-nums text-slate-950">
      {value ? (masked ? "•".repeat(value.length) : value) : <span className="text-base font-semibold tracking-normal text-slate-400">{label}</span>}
    </p>
    <div className="grid grid-cols-3 gap-3">
      {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(d => <button key={d} type="button" onClick={() => press(d)} className="floor-btn min-h-16 rounded-2xl border-2 border-slate-300 bg-white text-3xl font-black text-slate-950 active:bg-slate-100">{d}</button>)}
      <button type="button" onClick={() => onChange("")} className="floor-btn min-h-16 rounded-2xl border-2 border-slate-300 bg-slate-100 text-lg font-black text-slate-700">C</button>
      <button type="button" onClick={() => press("0")} className="floor-btn min-h-16 rounded-2xl border-2 border-slate-300 bg-white text-3xl font-black text-slate-950">0</button>
      <button type="button" aria-label="Delete last digit" onClick={() => onChange(value.slice(0, -1))} className="floor-btn min-h-16 rounded-2xl border-2 border-slate-300 bg-slate-100 text-2xl font-black text-slate-700">⌫</button>
    </div>
  </div>;
}

// ------------------------------------------------------------------------------------------------ bright light theme
const CONTRAST_KEY = "eos-floor-contrast";
export function useHighContrast(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(false);
  useEffect(() => { try { setOn(localStorage.getItem(CONTRAST_KEY) === "1"); } catch { /* optional */ } }, []);
  return [on, next => { setOn(next); try { localStorage.setItem(CONTRAST_KEY, next ? "1" : "0"); } catch { /* optional */ } }];
}
export function FloorFrame({ highContrast, children }: { highContrast: boolean; children: ReactNode }) {
  return <div data-floor-contrast={highContrast ? "high" : "normal"} className={`floor-frame mx-auto max-w-3xl space-y-5 ${highContrast ? "floor-high-contrast" : ""}`}>{children}</div>;
}

// ------------------------------------------------------------------------------------------------ QR scan to select
export function QrScanDialog({ title, blocked, onScan, onClose }: { title: string; blocked: string; onScan: (text: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [id] = useState(() => `floor-qr-${Math.random().toString(36).slice(2, 9)}`);
  useEffect(() => {
    let done = false; let scanner: { stop: () => Promise<void>; clear: () => void } | null = null;
    void import("html5-qrcode").then(async ({ Html5Qrcode }) => {
      if (!ref.current || done) return;
      const instance = new Html5Qrcode(id);
      scanner = instance as unknown as typeof scanner;
      await instance.start({ facingMode: "environment" }, { fps: 8, qrbox: 220 }, text => { if (!done) { done = true; onScan(text); } }, () => undefined);
    }).catch(() => setError(blocked));
    return () => { done = true; const s = scanner; if (s) void s.stop().then(() => s.clear()).catch(() => undefined); };
  }, [id, blocked, onScan]);
  return <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center">
    <div className="w-full max-w-md space-y-3 rounded-3xl bg-white p-4">
      <p className="text-lg font-black">{title}</p>
      <div id={id} ref={ref} className="min-h-64 overflow-hidden rounded-2xl bg-slate-900" />
      {error ? <Flash tone="fail">{error}</Flash> : null}
      <BigButton tone="light" onClick={onClose}>✕</BigButton>
    </div>
  </div>;
}

// ------------------------------------------------------------------------------------------------ installable app
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
/** FS-34: registers the service worker (production builds) and offers the browser's install prompt when it is ready. */
export function usePwa() {
  const [install, setInstall] = useState<InstallEvent | null>(null);
  useEffect(() => {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator && (process.env.NODE_ENV === "production" || new URLSearchParams(location.search).has("sw"))) {
      void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
    }
    const take = (e: Event) => { e.preventDefault(); setInstall(e as InstallEvent); };
    window.addEventListener("beforeinstallprompt", take);
    return () => window.removeEventListener("beforeinstallprompt", take);
  }, []);
  return install ? async () => { await install.prompt(); setInstall(null); } : null;
}

/** Last good copy of a floor read, so the screen still shows the stations and checks when the signal drops. */
export function cacheRead<T>(key: string, value?: T): T | null {
  try {
    if (value !== undefined) { localStorage.setItem(`eos-floor-cache:${key}`, JSON.stringify(value)); return value; }
    const raw = localStorage.getItem(`eos-floor-cache:${key}`);
    return raw ? JSON.parse(raw) as T : null;
  } catch { return null; }
}
