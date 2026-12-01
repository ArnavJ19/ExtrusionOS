"use client";

import Link from "next/link";
import { type FormEvent, useRef, useState } from "react";
import { autopilotAction } from "@/lib/actions/autopilot";
import { optionalReading, pressReasonLabel, pushMeasureFields, STOP_REASONS, type PushEvidence, type StationEvidence } from "@/lib/press/asset-performance";
import { fmtKg, fmtNum, fmtTime } from "@/lib/press/types";
import { Button } from "@/components/ui/button";

const stopButton = "min-h-14 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold disabled:opacity-50";
const failureReasons: readonly string[] = ["mechanical", "electrical", "hydraulic", "other"];

export function StationControls({ sessionId, jobId, evidence, onSaved, onFinish, closeLabel, closeMethod }: {
  sessionId: string; jobId?: string; evidence: StationEvidence; onSaved: () => Promise<void>; onFinish: () => void; closeLabel: string; closeMethod?: string;
}) {
  const [reason, setReason] = useState<keyof typeof STOP_REASONS | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef<string | null>(null);

  function openStop(next: keyof typeof STOP_REASONS) {
    requestId.current = null;
    setReason(next);
    setMessage(null);
  }

  async function update(command: "stop" | "resume", payload: object, text: string) {
    setBusy(true);
    try {
      const result = await autopilotAction("fs_press_execution", command, { session_id: sessionId, ...payload });
      setMessage({ error: !result.success, text: result.success ? text : result.error });
      if (result.success) {
        setReason(null);
        requestId.current = null;
        await onSaved();
      }
    } finally {
      setBusy(false);
    }
  }

  function saveStop(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reason || busy) return;
    const data = new FormData(event.currentTarget);
    const note = String(data.get("note") ?? "").trim();
    requestId.current ??= crypto.randomUUID();
    void update("stop", { reason, id: requestId.current, ...(note ? { note } : {}), ...(jobId ? { job_id: jobId } : {}) },
      failureReasons.slice(0, 3).includes(reason) ? "Breakdown reported to maintenance." : "Stoppage recorded.");
  }

  return <div className="space-y-3">
    {evidence.breakdown ? <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-950">
      {pressReasonLabel(evidence.breakdown.category)}. {evidence.breakdown.issue}{" "}
      {evidence.breakdown.job_id ? <Link className="underline" href={`/production/${evidence.breakdown.job_id}#production-readiness`}>Open held job</Link> : null}
    </p> : evidence.service_lock ? <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm">The press is waiting for maintenance return to service.</p> : null}
    {evidence.stop ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
      <p className="text-sm font-semibold">{pressReasonLabel(evidence.stop.reason)} since {fmtTime(evidence.stop.starts_at)}</p>
      <button type="button" className={stopButton} disabled={busy || evidence.service_lock}
        onClick={() => void update("resume", { stop_id: evidence.stop?.id }, "Stoppage closed.")}>Resume press</button>
    </div> : null}
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      <button type="button" className={stopButton} disabled={busy || evidence.service_lock || Boolean(evidence.stop)} onClick={() => openStop("die_change")}>Die change</button>
      <button type="button" className={stopButton} disabled={busy || evidence.service_lock} onClick={() => openStop(evidence.stop ? "mechanical" : "no_billet")}>Stoppage</button>
      {jobId ? <button type="button" className={stopButton} disabled={busy || evidence.service_lock || Boolean(evidence.stop)} onClick={onFinish}>
        {closeLabel}{closeMethod ? <span className="sr-only"> · {closeMethod}</span> : null}
      </button> : null}
    </div>
    {reason ? <form onSubmit={saveStop} className="grid gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 sm:grid-cols-2">
      <label className="block text-sm font-semibold">Stoppage reason
        <select className="form-input" value={reason} onChange={event => openStop(event.target.value as keyof typeof STOP_REASONS)}>
          {Object.entries(STOP_REASONS).filter(([value]) => !evidence.stop || failureReasons.slice(0, 3).includes(value))
            .map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select>
      </label>
      <label className="block text-sm font-semibold">Stoppage details
        <input name="note" className="form-input" required={failureReasons.includes(reason)} minLength={3} maxLength={300} />
      </label>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <Button disabled={busy}>{busy ? "Saving…" : "Start stoppage"}</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => setReason(null)}>Cancel</Button>
      </div>
    </form> : null}
    {message ? <p role={message.error ? "alert" : "status"} className="text-sm font-semibold">{message.text}</p> : null}
  </div>;
}

export function PushEvidenceLog({ recent, sessionId, onSaved }: { recent: PushEvidence[]; sessionId?: string; onSaved?: () => Promise<void> }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const active = recent.find(push => push.id === selected);

  async function save(event: FormEvent<HTMLFormElement>, pushId: string) {
    event.preventDefault();
    if (!sessionId || busy) return;
    const data = new FormData(event.currentTarget);
    const values = Object.fromEntries(pushMeasureFields.map(([key]) => [key, optionalReading(data, key)]));
    setBusy(true);
    try {
      const result = await autopilotAction("fs_press_execution", "measure", { session_id: sessionId, push_id: pushId, ...values });
      setMessage({ error: !result.success, text: result.success ? "Billet measurements saved." : result.error });
      if (result.success) { setSelected(null); await onSaved?.(); }
    } finally {
      setBusy(false);
    }
  }

  return <section aria-label="Billet push log" className="space-y-2 rounded-2xl border border-slate-200 bg-white p-4">
    <h3 className="font-bold">Billet push log</h3>
    {!recent.length ? <p className="text-sm text-slate-600">The first push will appear here.</p> : <ul className="divide-y">
      {recent.map(push => <li key={push.id} className="py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-sm"><strong>Push {push.seq}</strong> · {push.billet_code ?? "Billet ID pending"} · {fmtTime(push.event_at)}</p>
          {sessionId && push.gross_kg === null ? <button type="button" className="min-h-11 rounded-lg border px-3 text-sm font-bold"
            aria-expanded={selected === push.id} onClick={() => { setSelected(selected === push.id ? null : push.id); setMessage(null); }}>Measure push {push.seq}</button> : null}
        </div>
        <p className="text-xs text-slate-600">{push.billet_length_mm === null ? "Length pending" : `${fmtNum(push.billet_length_mm, 2)} mm billet`}
          {push.gross_kg !== null ? ` · ${fmtKg(push.good_kg, 3)} good / ${fmtKg(push.gross_kg, 3)} total` : " · Output pending"}</p>
        {push.measured ? <p className="text-xs text-slate-600">
          {pushMeasureFields.slice(1, 5).filter(([field]) => push[field] !== null).map(([field, label]) => `${label} ${fmtNum(push[field], 3)}`).join(" · ")}
        </p> : null}
      </li>)}
    </ul>}
    {active && active.gross_kg === null ? <form key={active.id} className="space-y-3 rounded-xl bg-slate-50 p-3" onSubmit={event => void save(event, active.id)}>
      <p className="text-sm font-bold">Measurements for push {active.seq}</p>
      <p className="text-xs text-slate-600">Record weighed good and total output together.</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {pushMeasureFields.map(([field, label]) => <label className="block text-sm font-semibold" key={field}>{label}
          <input className="form-input" name={field} type="number" min={0} step="any" inputMode="decimal"
            defaultValue={active[field] ?? undefined} />
        </label>)}
      </div>
      <Button disabled={busy}>{busy ? "Saving…" : "Save billet measurements"}</Button>
    </form> : null}
    {message ? <p role={message.error ? "alert" : "status"} className="text-sm font-semibold">{message.text}</p> : null}
  </section>;
}
