"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { operationsHealthAction } from "@/lib/actions/operations-health";
import { HEALTH_SIGNAL_KEYS, INCIDENT_SEVERITIES } from "@/lib/operations/health";

type Signal = (typeof HEALTH_SIGNAL_KEYS)[number];
const field = "min-h-11 field-full rounded-xl border px-3";

// Phase 16 (§51): record an operational incident, then mark it contained and resolved with the cause and the fix.
export function OpenIncidentForm({ signal }: { signal?: Signal }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return <form className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 md:grid-cols-2" onSubmit={(event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const impact = String(form.get("impact") ?? "").trim();
    start(async () => {
      const result = await operationsHealthAction({ command: "incident.open", payload: {
        title: String(form.get("title") ?? ""), severity: String(form.get("severity") ?? "minor"),
        ...(signal ? { signal_key: signal } : {}), ...(impact ? { impact } : {}) } });
      if (!result.success) { setError(result.error); return; }
      setError(null); router.replace("/settings/system-health/incidents"); router.refresh();
    });
  }}>
    <h2 className="font-bold md:col-span-2">Record an incident{signal ? ` for “${signal.replace(/_/g, " ")}”` : ""}</h2>
    <label className="text-sm font-semibold">What is wrong<input name="title" required minLength={3} maxLength={160} className={field} placeholder="WhatsApp messages not sending since 10:30" /></label>
    <label className="text-sm font-semibold">Severity<select name="severity" defaultValue="major" className={field}>
      {INCIDENT_SEVERITIES.map((s) => <option key={s} value={s}>{s === "critical" ? "Critical: work has stopped" : s === "major" ? "Major: work is slowed" : "Minor: workaround in use"}</option>)}</select></label>
    <label className="text-sm font-semibold md:col-span-2">Who or what is affected (optional)<textarea name="impact" maxLength={1000} rows={2} className="w-full rounded-xl border p-3" /></label>
    {error ? <p role="alert" className="text-sm font-semibold text-rose-700 md:col-span-2">{error}</p> : null}
    <button disabled={pending} className="min-h-11 rounded-xl bg-slate-900 px-4 font-semibold text-white disabled:opacity-60 md:col-span-2 md:justify-self-start">{pending ? "Saving…" : "Record incident"}</button>
  </form>;
}

export function IncidentProgress({ id, status }: { id: string; status: "open" | "mitigated" }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const submit = (command: "incident.mitigate" | "incident.resolve", note: string) => start(async () => {
    const result = await operationsHealthAction({ command, payload: { id, note } });
    if (!result.success) { setError(result.error); return; }
    setError(null); router.refresh();
  });
  return <form className="mt-3 space-y-2" onSubmit={(event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
    submit(action === "resolve" ? "incident.resolve" : "incident.mitigate", String(form.get("note") ?? ""));
  }}>
    <label className="block text-sm font-semibold">{status === "open" ? "What was done, or the cause and fix" : "Cause and fix"}
      <textarea name="note" required minLength={5} maxLength={2000} rows={2} className="w-full rounded-xl border p-3" /></label>
    {error ? <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p> : null}
    <div className="flex flex-wrap gap-2">
      {status === "open" ? <button name="action" value="mitigate" disabled={pending} className="min-h-11 rounded-xl border bg-white px-4 font-semibold disabled:opacity-60">Contained</button> : null}
      <button name="action" value="resolve" disabled={pending} className="min-h-11 rounded-xl bg-slate-900 px-4 font-semibold text-white disabled:opacity-60">Resolved</button></div>
  </form>;
}
