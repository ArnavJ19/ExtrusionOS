"use client";

// Shared pieces for the costing and MIS screens (FS-12/38/74/77/123): one gateway read with reload, one write with its
// message, the period picker and the money/weight text. Every call goes through the allow-listed server action
// (lib/actions/fs-costing); numbers are formatted by lib/utils/format and derived by lib/calculations/costing.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { fsCostingAction } from "@/lib/actions/fs-costing";
import { formatCurrency, formatPercent, formatWeight } from "@/lib/utils/format";
import { businessToday } from "@/lib/utils/business-date";

export { Empty, Failure, Loading, Message, Pager, Pill, Section, buttonClass, inputClass, secondaryClass } from "../order-to-cash/ui";
export type Note = { tone: "ok" | "error"; text: string } | null;

export function useCostRead<T>(rpc: string, command: string, payload: Record<string, unknown>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const key = JSON.stringify(payload);
  const depKey = JSON.stringify(deps);
  const reload = useCallback(async () => {
    setLoading(true);
    const result = await fsCostingAction(rpc, command, JSON.parse(key));
    setLoading(false);
    if (!result.success) { setError(result.error); return; }
    setError(null); setData(result.data as T);
  }, [rpc, command, key, depKey]);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, loading, reload };
}

export async function costWrite<T = unknown>(rpc: string, command: string, payload: Record<string, unknown>, setMessage: (m: Note) => void, ok?: string) {
  const result = await fsCostingAction(rpc, command, payload);
  if (!result.success) { setMessage({ tone: "error", text: result.error }); return null; }
  if (ok) setMessage({ tone: "ok", text: ok });
  return result.data as T;
}

/** INR, or "Not captured" for an unknown amount (never ₹0.00 for missing). */
export const inr = (v: unknown) => formatCurrency(v as number | string | null | undefined);
export const kg = (v: unknown) => formatWeight(v as number | string | null | undefined);
export const pct = (v: unknown) => formatPercent(v as number | string | null | undefined);
export const perKgText = (v: unknown) => { const t = inr(v); return t === "Not captured" || t === "Unavailable" ? t : `${t}/kg`; };

export function useMonthPeriod() {
  const today = businessToday();
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  return { from, to, setFrom, setTo, today };
}

export function PeriodPicker({ from, to, today, setFrom, setTo }: { from: string; to: string; today: string; setFrom: (v: string) => void; setTo: (v: string) => void }) {
  return <div className="flex flex-wrap gap-2">
    <label className="text-xs font-semibold">From<input type="date" className="min-h-11 w-full rounded-xl border border-neutral-300 bg-white px-3 text-sm" value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} /></label>
    <label className="text-xs font-semibold">To<input type="date" className="min-h-11 w-full rounded-xl border border-neutral-300 bg-white px-3 text-sm" value={to} max={today} onChange={e => e.target.value && setTo(e.target.value)} /></label>
  </div>;
}

export function Tile({ label, value, sub, href, tone }: { label: string; value: ReactNode; sub?: ReactNode; href?: string; tone?: "bad" | "good" | "warn" }) {
  const toneClass = tone === "bad" ? "border-rose-200 bg-rose-50" : tone === "warn" ? "border-amber-200 bg-amber-50" : tone === "good" ? "border-emerald-200 bg-emerald-50" : "border-neutral-200 bg-white";
  const body = <><p className="text-xs font-bold uppercase text-neutral-500">{label}</p><p className="mt-1 text-xl font-black tabular-nums">{value}</p>{sub ? <p className="mt-1 text-xs text-neutral-600">{sub}</p> : null}</>;
  return href ? <Link href={href} className={`stat-tile block min-w-0 rounded-xl border p-3 hover:border-orange/60 ${toneClass}`}>{body}</Link> : <div className={`stat-tile min-w-0 rounded-xl border p-3 ${toneClass}`}>{body}</div>;
}

/** The strip of costing screens. */
export const COST_TABS = [
  { href: "/insights/costing", label: "Overview" }, { href: "/insights/costing/database", label: "Job costs" }, { href: "/insights/costing/profit", label: "Profit" },
  { href: "/insights/costing/variance", label: "Estimate vs actual" }, { href: "/insights/costing/energy", label: "Energy" }, { href: "/insights/costing/rates", label: "Rates" },
  { href: "/insights/mis", label: "MIS packs" }, { href: "/insights/mis/budget", label: "Budget" }
] as const;
export function CostTabs({ current }: { current: string }) {
  return <nav aria-label="Costing and MIS" className="flex min-w-0 flex-wrap gap-1 rounded-2xl border border-neutral-200 bg-white p-1 text-sm">
    {COST_TABS.map(t => <Link key={t.href} href={t.href} aria-current={current === t.href ? "page" : undefined}
      className={`rounded-xl px-3 py-2 font-semibold ${current === t.href ? "bg-neutral-950 text-white" : "hover:bg-neutral-100"}`}>{t.label}</Link>)}
  </nav>;
}

export function Missing({ items, pending }: { items?: string[] | null; pending?: string[] | null }) {
  if (!items?.length && !pending?.length) return null;
  return <ul className="space-y-1 text-xs">
    {(items ?? []).map(m => <li key={m} className="rounded-lg bg-amber-50 px-2 py-1 text-amber-900">Missing: {m}</li>)}
    {(pending ?? []).map(m => <li key={m} className="rounded-lg bg-neutral-100 px-2 py-1 text-neutral-700">{m}</li>)}
  </ul>;
}
