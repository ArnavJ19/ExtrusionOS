"use client";

// FS-86 pieces the notifications inbox shows: the urgency badge and "I'm on it" for act-now alerts. Kept free of the
// gateway action so the inbox stays light.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { acknowledgeNotificationAction } from "@/lib/actions/notifications";

const URG_CLS: Record<string, string> = { act_now: "bg-rose-600 text-white", today: "bg-amber-100 text-amber-950", fyi: "bg-slate-100 text-slate-700" };
const URG_LABEL: Record<string, string> = { act_now: "Act now", today: "Today", fyi: "FYI" };
const when = (value: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));

export function UrgencyBadge({ urgency }: { urgency: string | null | undefined }) {
  if (!urgency) return null;
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-black uppercase ${URG_CLS[urgency] ?? ""}`}>{URG_LABEL[urgency] ?? urgency}</span>;
}

/** "I'm on it" on an act-now alert: stops its escalation. */
export function AckButton({ notificationId, acknowledgedAt }: { notificationId: string; acknowledgedAt: string | null }) {
  const [done, setDone] = useState<string | null>(acknowledgedAt);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  if (done) return <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-800"><Check className="h-4 w-4" aria-hidden="true" />Acknowledged {when(done)}</span>;
  return <span className="inline-flex flex-col items-end gap-1"><button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-rose-600 px-3 text-sm font-black text-white disabled:opacity-50" disabled={busy}
    onClick={async () => { setBusy(true); const r = await acknowledgeNotificationAction(notificationId); setBusy(false); if (r.success) { setDone(new Date().toISOString()); router.refresh(); } else setError(r.error); }}>
    {busy ? "Saving…" : "I'm on it"}</button>{error ? <span role="alert" className="text-xs text-rose-800">{error}</span> : null}</span>;
}
