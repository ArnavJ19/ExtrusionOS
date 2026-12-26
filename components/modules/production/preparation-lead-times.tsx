"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { preparationAction } from "@/lib/actions/preparation-deadlines";
import { LEAD_TIME_FIELDS, type LeadTimeKey } from "@/lib/workflow/preparation-deadlines";

const input = "mt-1 field-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";

export function PreparationLeadTimesForm({ values, canEdit }: { values: Record<string, unknown>; canEdit: boolean }) {
  const router = useRouter();
  const keys = Object.keys(LEAD_TIME_FIELDS) as LeadTimeKey[];
  const [form, setForm] = useState<Record<LeadTimeKey, string>>(() =>
    Object.fromEntries(keys.map(k => [k, values[k] === null || values[k] === undefined ? "" : String(values[k])])) as Record<LeadTimeKey, string>);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMessage(null);
    const payload = Object.fromEntries(keys.map(k => [k, form[k].trim() === "" ? null : Number(form[k])]));
    const result = await preparationAction({ command: "lead_times.set", values: payload });
    setBusy(false);
    setMessage(result.success ? { ok: true, text: "Lead times saved. Every scheduled job's deadlines were re-evaluated." } : { ok: false, text: result.error });
    if (result.success) router.refresh();
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {keys.map(k => (
          <label key={k} className="text-sm font-semibold text-slate-700">
            {LEAD_TIME_FIELDS[k].label} ({LEAD_TIME_FIELDS[k].unit})
            <input className={input} type="number" inputMode="decimal" min={0} max={LEAD_TIME_FIELDS[k].max} step="0.5" value={form[k]} disabled={!canEdit || busy}
              placeholder="Not set" onChange={e => setForm({ ...form, [k]: e.target.value })} />
          </label>
        ))}
      </div>
      <p className="text-xs text-slate-600">Leave a field empty when the factory has not agreed a duration: jobs that need it show “Lead time not set” instead of a guessed deadline.</p>
      {canEdit
        ? <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save lead times"}</Button>
        : <p className="text-sm text-slate-600">Only the owner, admin, factory manager or production manager can change lead times.</p>}
      {message ? <p role={message.ok ? "status" : "alert"} className={`text-sm font-semibold ${message.ok ? "text-emerald-800" : "text-red-800"}`}>{message.text}</p> : null}
    </form>
  );
}
