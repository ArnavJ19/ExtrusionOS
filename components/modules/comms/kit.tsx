"use client";

// Shared pieces for the events and communication screens: the gateway call, a read hook with loading and error
// states, a 10-row pager, tiles and small badges. Every call goes through autopilotAction("fs_comms", …), which
// validates the payload and lets the database check the role and company.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { autopilotAction, type ApResult } from "@/lib/actions/autopilot";
import type { CommsCommand } from "@/lib/comms/commands";

export function commsCall<T = unknown>(command: CommsCommand, payload: Record<string, unknown> = {}): Promise<ApResult<T>> {
  return autopilotAction("fs_comms", command, payload) as Promise<ApResult<T>>;
}

export function useRead<T>(command: CommsCommand, payload: Record<string, unknown>) {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState<string | null>(null); const [loading, setLoading] = useState(true);
  const key = JSON.stringify(payload);
  const load = useCallback(async () => {
    setLoading(true); const r = await commsCall<T>(command, JSON.parse(key) as Record<string, unknown>); setLoading(false);
    if (r.success) { setData(r.data); setError(null); } else setError(r.error);
  }, [command, key]);
  useEffect(() => { void load(); }, [load]);
  return { data, error, loading, reload: load };
}

export function Notice({ tone, children }: { tone: "ok" | "fail" | "info" | "warn"; children: ReactNode }) {
  const cls = { ok: "border-emerald-500 bg-emerald-50 text-emerald-950", fail: "border-rose-500 bg-rose-50 text-rose-950", info: "border-sky-400 bg-sky-50 text-sky-950", warn: "border-amber-400 bg-amber-50 text-amber-950" }[tone];
  return <p role={tone === "fail" ? "alert" : "status"} className={`rounded-2xl border-2 p-3 text-sm font-semibold ${cls}`}>{children}</p>;
}

export function Loading({ what = "Loading…" }: { what?: string }) { return <p role="status" className="text-sm text-slate-600">{what}</p>; }
export function Empty({ children }: { children: ReactNode }) { return <p className="rounded-2xl border border-dashed p-4 text-sm text-slate-500">{children}</p>; }

export function Pager({ page, total, onPage, size = 10 }: { page: number; total: number; onPage: (p: number) => void; size?: number }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return <div className="flex flex-wrap items-center justify-between gap-3 text-sm"><span>{total} record{total === 1 ? "" : "s"} · page {page} of {pages}</span>
    <span className="flex gap-2"><button type="button" className="min-h-11 rounded-xl border px-3 font-bold disabled:opacity-40" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <button type="button" className="min-h-11 rounded-xl border px-3 font-bold disabled:opacity-40" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button></span></div>;
}

export function Tile({ label, value, tone = "plain", hint }: { label: string; value: ReactNode; tone?: "plain" | "good" | "warn" | "bad"; hint?: string }) {
  const cls = { plain: "border-slate-200 bg-white", good: "border-emerald-300 bg-emerald-50", warn: "border-amber-300 bg-amber-50", bad: "border-rose-300 bg-rose-50" }[tone];
  return <div className={`stat-tile rounded-3xl border-2 p-4 ${cls}`}><p className="text-xs font-black uppercase tracking-wider text-slate-600">{label}</p><p className="mt-1 text-3xl font-black tabular-nums">{value}</p>{hint ? <p className="mt-1 text-xs text-slate-600">{hint}</p> : null}</div>;
}

const STATE_CLS: Record<string, string> = {
  done: "bg-emerald-100 text-emerald-900", sent: "bg-emerald-100 text-emerald-900", delivered: "bg-emerald-100 text-emerald-900", read: "bg-emerald-600 text-white", opted_in: "bg-emerald-100 text-emerald-900",
  pending: "bg-sky-100 text-sky-900", queued: "bg-sky-100 text-sky-900", sending: "bg-sky-200 text-sky-950", held: "bg-violet-100 text-violet-900",
  skipped: "bg-slate-100 text-slate-700", failed: "bg-rose-100 text-rose-900", manually_logged: "bg-slate-100 text-slate-700"
};
export function StateBadge({ state }: { state: string }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-black ${STATE_CLS[state] ?? "bg-slate-100 text-slate-700"}`}>{state.replace(/_/g, " ")}</span>;
}
export { UrgencyBadge } from "./ack";

export const btn = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-4 text-sm font-bold disabled:opacity-50";
export const btnDark = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-slate-950 px-4 text-sm font-black text-white disabled:opacity-50";
export const input = "min-h-11 field-full rounded-xl border px-3 text-sm";
