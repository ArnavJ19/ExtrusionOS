"use client";

// FS-59: four big buttons on a station call maintenance, the die shop, quality or material. The call goes through the
// offline queue (sent once, even after a dropped signal); the department's people are notified; the board shows who
// is waiting and for how long; acknowledge and resolve are timestamped for the response-time report.
import { useCallback, useEffect, useState } from "react";
import { Wrench, Hammer, ShieldCheck, Package } from "lucide-react";
import { DEPARTMENTS, minutesSince, type Department, type Station } from "@/lib/floor/shop-floor";
import type { FloorKey, FloorPair } from "@/lib/i18n/floor";
import type { OfflineQueue } from "@/components/modules/offline/offline-queue";
import { useLiveTables } from "@/lib/realtime/live";
import { Bi, BigButton, Flash, floorCall, signal } from "./floor-kit";
import { visibleInterval } from "@/lib/hooks/visible-interval";

const ICONS: Record<Department, typeof Wrench> = { maintenance: Wrench, die_shop: Hammer, quality: ShieldCheck, material: Package };
export type HelpCall = { id: string; call_number: string; department: Department; station: Station; machine_id: string | null; machine_name: string | null; note: string | null; status: string;
  raised_by: string; operator: string; raised_at: string; acknowledged_by: string | null; acknowledged_at: string | null; resolved_by: string | null; resolved_at: string | null;
  resolution: string | null; ack_minutes: number | null; resolve_minutes: number | null; already_open?: boolean; notified?: number };

export function HelpButtons({ t, station, machineId, operatorToken, queue, disabled, onCalled }: { t: FloorPair; station: Station; machineId: string | null; operatorToken?: string; queue: OfflineQueue; disabled?: boolean; onCalled?: () => void }) {
  const [busy, setBusy] = useState<Department | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "fail" | "queued" | "info"; text: string } | null>(null);
  // A call kept on the phone is cleared from the screen once the queue has sent it.
  const pending = queue.pending.length;
  useEffect(() => { if (pending === 0) setMessage(m => (m?.tone === "queued" ? null : m)); }, [pending]);
  async function call(department: Department) {
    if (busy) return;
    setBusy(department); setMessage(null);
    const dept = t(`sf.dept.${department}` as FloorKey).main;
    const outcome = await queue.submit({ rpc: "ap_floor", command: "help_raise", label: `Help call: ${dept}`,
      payload: { request_id: crypto.randomUUID(), department, station, ...(machineId ? { machine_id: machineId } : {}), ...(operatorToken ? { operator_token: operatorToken } : {}) } });
    setBusy(null);
    if (outcome.kind === "applied") {
      const c = outcome.data as HelpCall;
      if (c?.already_open) { signal("queued"); setMessage({ tone: "info", text: t("sf.alreadyCalled", { dept, m: minutesSince(c.raised_at) }).main }); }
      else { signal("ok"); setMessage({ tone: "ok", text: t("sf.called", { dept, n: c?.notified ?? 0 }).main }); onCalled?.(); }
    } else if (outcome.kind === "retry") { signal("queued"); setMessage({ tone: "queued", text: t("sf.queuedCall").main }); }
    else { signal("fail"); setMessage({ tone: "fail", text: t("sf.callFailed", { error: outcome.message }).main }); }
  }
  return <section aria-label={t("sf.help").main} className="space-y-3">
    <div><h2 className="text-xl font-black"><Bi start {...t("sf.help")} /></h2><p className="text-sm text-slate-600">{t("sf.helpHint").main}</p></div>
    <div className="grid grid-cols-2 gap-3">{DEPARTMENTS.map(d => { const Icon = ICONS[d];
      return <BigButton key={d} tone="amber" disabled={disabled || !!busy} onClick={() => void call(d)} className="min-h-24 flex-col gap-1">
        <Icon className="h-7 w-7" aria-hidden="true" /><Bi {...t(`sf.dept.${d}` as FloorKey)} /></BigButton>; })}</div>
    {message ? <Flash tone={message.tone}>{message.text}</Flash> : null}
  </section>;
}

type Board = { departments: { department: Department; calls: HelpCall[]; open_count: number; can_answer: boolean }[]; as_of: string };

export function HelpBoard({ t, operatorToken }: { t: FloorPair; operatorToken?: string }) {
  const [board, setBoard] = useState<Board | null>(null); const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const load = useCallback(async () => { const r = await floorCall<Board>("help_board"); if (r.success) { setBoard(r.data); setError(null); } else setError(r.error); }, []);
  useEffect(() => { void load(); const tick = setInterval(() => setNow(Date.now()), 30000); const stopPoll = visibleInterval(() => { void load(); }, 60000); return () => { clearInterval(tick); stopPoll(); }; }, [load]);
  useLiveTables("floor-help", ["floor_help_calls"], () => { void load(); }, 800);
  if (error) return <Flash tone="fail">{error}</Flash>;
  if (!board) return <p role="status">…</p>;
  return <div className="grid gap-4 md:grid-cols-2">{board.departments.map(d => <section key={d.department} aria-label={t(`sf.dept.${d.department}` as FloorKey).main}
    className={`space-y-3 rounded-3xl border-2 p-4 ${d.open_count ? "border-amber-500 bg-amber-50" : "border-slate-200 bg-white"}`}>
    <div className="flex items-center justify-between"><h2 className="text-xl font-black"><Bi {...t(`sf.dept.${d.department}` as FloorKey)} /></h2><span className="rounded-full bg-slate-950 px-3 py-1 text-sm font-black text-white">{d.open_count}</span></div>
    {d.calls.length ? d.calls.map(c => <CallCard key={c.id} t={t} call={c} canAnswer={d.can_answer} now={now} operatorToken={operatorToken} onChanged={load} />) : <p className="text-slate-600">{t("sf.noCalls").main}</p>}
  </section>)}</div>;
}

function CallCard({ t, call, canAnswer, now, operatorToken, onChanged }: { t: FloorPair; call: HelpCall; canAnswer: boolean; now: number; operatorToken?: string; onChanged: () => void }) {
  const [busy, setBusy] = useState(false); const [resolving, setResolving] = useState(false); const [text, setText] = useState(""); const [error, setError] = useState<string | null>(null);
  async function act(command: "help_ack" | "help_resolve") {
    setBusy(true); setError(null);
    const r = await floorCall(command, { id: call.id, ...(command === "help_resolve" ? { resolution: text } : {}), ...(operatorToken ? { operator_token: operatorToken } : {}) });
    setBusy(false);
    if (!r.success) { signal("fail"); setError(r.error); return; }
    signal("ok"); setResolving(false); setText(""); onChanged();
  }
  const waited = minutesSince(call.raised_at, now);
  return <article className="space-y-2 rounded-2xl border bg-white p-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <p className="text-lg font-black">{call.machine_name ?? t(`sf.station.${call.station}` as FloorKey).main}</p>
      <p className={`text-base font-black ${waited >= 10 && call.status === "open" ? "text-rose-700" : "text-amber-800"}`}>{t("sf.waitingFor", { m: waited }).main}</p>
    </div>
    <p className="text-sm text-slate-700">{call.call_number} · {t("sf.calledBy", { name: call.operator }).main}{call.note ? ` · ${call.note}` : ""}</p>
    {call.status === "acknowledged" ? <p className="text-sm font-bold text-sky-800">{t("sf.ackedBy", { name: call.acknowledged_by }).main}</p> : null}
    {canAnswer ? resolving ? <div className="space-y-2">
      <label className="block text-sm font-bold">{t("sf.whatDone").main}<input className="form-input mt-1 min-h-12" value={text} maxLength={300} onChange={e => setText(e.target.value)} /></label>
      <div className="grid grid-cols-2 gap-2"><BigButton tone="light" onClick={() => setResolving(false)}>{t("sf.back").main}</BigButton><BigButton tone="green" disabled={busy || text.trim().length < 3} onClick={() => void act("help_resolve")}><Bi {...t("sf.done")} /></BigButton></div>
    </div> : <div className="grid grid-cols-2 gap-2">
      {call.status === "open" ? <BigButton tone="blue" disabled={busy} onClick={() => void act("help_ack")}><Bi {...t("sf.ack")} /></BigButton> : <span />}
      <BigButton tone="green" disabled={busy} onClick={() => setResolving(true)}><Bi {...t("sf.resolve")} /></BigButton>
    </div> : null}
    {error ? <Flash tone="fail">{error}</Flash> : null}
  </article>;
}
