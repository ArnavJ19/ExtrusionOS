"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { intelligenceAction } from "@/lib/actions/operational-intelligence";
import { THRESHOLD_LABEL, thresholdFields } from "@/lib/intelligence/operational";

type Key = keyof typeof thresholdFields;
const KEYS = Object.keys(thresholdFields) as Key[];
const field = "min-h-10 field-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950";

/** Owner thresholds for the recommendation detectors; saving is audited. */
export function ThresholdsForm({ values }: { values: Record<Key, number> }) {
  const router = useRouter(); const [busy, start] = useTransition(); const [message, setMessage] = useState("");
  const [form, setForm] = useState<Record<Key, string>>(() => Object.fromEntries(KEYS.map((k) => [k, String(values[k])])) as Record<Key, string>);
  const [reason, setReason] = useState("");
  return <form className="space-y-3" onSubmit={(e) => {
    e.preventDefault();
    start(async () => {
      const r = await intelligenceAction({ command: "settings.save", ...form, reason });
      setMessage(r.success ? "Saved. Recommendations use the new thresholds from now." : r.error);
      if (r.success) { setReason(""); router.refresh(); }
    });
  }}>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {KEYS.map((k) => <label key={k} className="block min-w-0 text-sm font-semibold">{THRESHOLD_LABEL[k].label}
        <input required inputMode="decimal" className={field} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} aria-describedby={`${k}-help`} />
        <span id={`${k}-help`} className="block text-xs font-normal text-slate-500">{THRESHOLD_LABEL[k].help}</span></label>)}
    </div>
    <label className="block text-sm font-semibold">Reason<input required minLength={5} maxLength={300} className={field} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    <Button type="submit" disabled={busy}>Save thresholds</Button>
    {message ? <p role="status" aria-live="polite" className="text-sm font-semibold text-slate-700">{message}</p> : null}
  </form>;
}
