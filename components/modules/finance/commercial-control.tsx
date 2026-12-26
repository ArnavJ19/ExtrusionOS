"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { commercialControlAction } from "@/lib/actions/commercial-control";

const field = "min-h-10 field-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950";
const label = "block min-w-0 text-sm font-semibold";
const status = (message: string) => message ? <p role="status" aria-live="polite" className="text-sm font-semibold text-slate-700">{message}</p> : null;

function useCommand() {
  const router = useRouter(); const [busy, start] = useTransition(); const [message, setMessage] = useState("");
  const run = (input: Record<string, unknown>, done: (data: unknown) => string, after?: () => void) => start(async () => {
    const r = await commercialControlAction(input);
    setMessage(r.success ? done(r.data) : r.error);
    if (r.success) { after?.(); router.refresh(); }
  });
  return { busy, message, run };
}

type Candidate = { id: string; expense_number: string | null; supplier: string | null; description: string | null; balance: number; due_date: string | null };
const money = (v: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(v);

/** Accounts raises a release; owner or admin may instead release at once as an emergency, which someone else reviews later. */
export function RequestPaymentRelease({ candidates, canEmergency }: { candidates: Candidate[]; canEmergency: boolean }) {
  const [expense, setExpense] = useState(""); const [amount, setAmount] = useState(""); const [reason, setReason] = useState(""); const [emergency, setEmergency] = useState(false);
  const { busy, message, run } = useCommand();
  const chosen = candidates.find((c) => c.id === expense);
  if (!candidates.length) return <p className="text-sm text-slate-500">No approved expense has a balance to pay.</p>;
  return <form className="space-y-3" onSubmit={(e) => {
    e.preventDefault();
    run({ command: emergency ? "payment.emergency" : "payment.request", expense_id: expense, amount, reason },
      () => emergency ? "Emergency release recorded for one day. A different person must review it." : "Release requested. An approver has been notified.",
      () => { setExpense(""); setAmount(""); setReason(""); setEmergency(false); });
  }}>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className={label}>Expense<select required className={field} value={expense} onChange={(e) => setExpense(e.target.value)}>
        <option value="">Choose an approved expense</option>
        {candidates.map((c) => <option key={c.id} value={c.id}>{c.expense_number} · {c.supplier ?? "Supplier"} · {money(c.balance)} due{c.due_date ? ` ${c.due_date}` : ""}</option>)}
      </select></label>
      <label className={label}>Amount (INR)<input required inputMode="decimal" className={field} value={amount} onChange={(e) => setAmount(e.target.value)}
        placeholder={chosen ? `Up to ${chosen.balance}` : ""} /></label>
      <label className={label}>Reason<input required minLength={emergency ? 20 : 5} maxLength={300} className={field} value={reason} onChange={(e) => setReason(e.target.value)}
        placeholder={emergency ? "Why this cannot wait for an approver (20+ characters)" : "e.g. Due as per PO terms"} /></label>
    </div>
    {canEmergency ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={emergency} onChange={(e) => setEmergency(e.target.checked)} />
      Emergency release: pay now without an approver; valid one day and reviewed afterwards by someone else</label> : null}
    <Button type="submit" disabled={busy}>{emergency ? "Release now (emergency)" : "Request release"}</Button>
    {status(message)}
  </form>;
}

export function ReleaseDecision({ id, actions }: { id: string; actions: { approve: boolean; reject: boolean; cancel: boolean; review: boolean } }) {
  const [note, setNote] = useState("");
  const { busy, message, run } = useCommand();
  if (!actions.approve && !actions.reject && !actions.cancel && !actions.review) return null;
  const result = (d: unknown) => (d as { message?: string; status?: string })?.message ?? `Done: ${(d as { status?: string })?.status ?? "saved"}.`;
  return <div className="space-y-2">
    <input aria-label="Note" maxLength={300} className={field} value={note} onChange={(e) => setNote(e.target.value)}
      placeholder={actions.review ? "Review: what you checked (5+ characters)" : "Note (a reason is required to reject)"} />
    <div className="flex flex-wrap gap-2">
      {actions.approve ? <Button type="button" disabled={busy} onClick={() => run({ command: "payment.approve", id, note }, result, () => setNote(""))}>Approve</Button> : null}
      {actions.reject ? <Button type="button" variant="secondary" disabled={busy} onClick={() => run({ command: "payment.reject", id, note }, result, () => setNote(""))}>Reject</Button> : null}
      {actions.cancel ? <Button type="button" variant="secondary" disabled={busy} onClick={() => run({ command: "payment.cancel", id, note }, result)}>Cancel request</Button> : null}
      {actions.review ? <Button type="button" disabled={busy} onClick={() => run({ command: "payment.review", id, note }, result, () => setNote(""))}>Mark reviewed</Button> : null}
    </div>
    {status(message)}
  </div>;
}

export function ControlSettingsForm({ settings }: { settings: { approval_valid_days: number; escalate_after_hours: number; overhead_per_kg: number | null } }) {
  const [days, setDays] = useState(String(settings.approval_valid_days)); const [hours, setHours] = useState(String(settings.escalate_after_hours));
  const [overhead, setOverhead] = useState(settings.overhead_per_kg === null ? "" : String(settings.overhead_per_kg)); const [reason, setReason] = useState("");
  const { busy, message, run } = useCommand();
  return <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run({ command: "settings.save", approval_valid_days: days, escalate_after_hours: hours, overhead_per_kg: overhead, reason }, () => "Saved.", () => setReason("")); }}>
    <div className="grid gap-3 sm:grid-cols-4">
      <label className={label}>Release valid for (days)<input required inputMode="numeric" className={field} value={days} onChange={(e) => setDays(e.target.value)} /></label>
      <label className={label}>Escalate after (hours)<input required inputMode="numeric" className={field} value={hours} onChange={(e) => setHours(e.target.value)} /></label>
      <label className={label}>Overhead per good kg (INR, blank = none)<input inputMode="decimal" className={field} value={overhead} onChange={(e) => setOverhead(e.target.value)} /></label>
      <label className={label}>Reason<input required minLength={5} maxLength={300} className={field} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    </div>
    <Button type="submit" disabled={busy}>Save settings</Button>
    {status(message)}
  </form>;
}
