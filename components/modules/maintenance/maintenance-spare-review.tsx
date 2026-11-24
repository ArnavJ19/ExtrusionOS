"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { changeMaintenanceSpareCountAction, readMaintenanceSpareLedgerAction } from "@/lib/actions/maintenance";
import { formatNumeric } from "@/lib/utils/numeric-display";

type Ledger = Extract<Awaited<ReturnType<typeof readMaintenanceSpareLedgerAction>>, { success: true }>["balance"];

export function MaintenanceSpareReview({ partId, name, canReview, onSaved }: {
  partId: string; name: string; canReview: boolean; onSaved: () => Promise<void>;
}) {
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [quantity, setQuantity] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const submission = useRef<{ key: string; id: string } | null>(null);
  const loading = useRef(0);

  async function load() {
    const request = ++loading.current;
    setError("");
    try {
      const result = await readMaintenanceSpareLedgerAction(partId);
      if (request !== loading.current) return;
      if (!result.success) throw Error(result.error);
      setLedger(result.balance);
    } catch (failure) {
      if (request === loading.current) setError(failure instanceof Error ? failure.message : "Could not load the spare stock.");
    }
  }

  useEffect(() => {
    void load();
    return () => { loading.current++; };
  }, [partId]);

  async function save(decision?: "approved" | "rejected") {
    if (saving || note.trim().length < 10) return;
    setSaving(true);
    setError("");
    setStatus("");
    try {
      const key = JSON.stringify([quantity, note.trim()]);
      if (!submission.current || submission.current.key !== key) submission.current = { key, id: crypto.randomUUID() };
      const result = decision && ledger?.pending_count
        ? await changeMaintenanceSpareCountAction({ kind: "review", request: ledger.pending_count.id, decision, note })
        : await changeMaintenanceSpareCountAction({ kind: "submit", request: submission.current.id, part: partId, quantity, note });
      if (!result.success) throw Error(result.error);
      setQuantity("");
      setNote("");
      submission.current = null;
      setStatus(decision === "approved" ? "Count approved and stock reconciled." : decision === "rejected" ? "Count rejected." : "Count sent for review.");
      await Promise.all([load(), onSaved()]);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save the spare count.");
    } finally {
      setSaving(false);
    }
  }

  const count = ledger?.pending_count;
  const showForm = !!ledger && (!count || canReview);
  return (
    <section aria-label="Spare stock review" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <h2 className="font-bold">{name} stock review</h2>
      {error ? <p role="alert" className="text-sm text-red-800">{error}</p> : null}
      {status ? <p role="status" className="text-sm text-slate-700">{status}</p> : null}
      {!ledger ? <p className="text-sm text-slate-600">{error ? "Stock review unavailable." : "Loading spare stock..."}</p> : <>
        <p className="text-sm text-slate-700">
          {ledger.ledger_balance === null ? "Ledger balance unavailable." : `Ledger ${formatNumeric(ledger.ledger_balance)} ${ledger.unit}. Opening observation ${formatNumeric(ledger.opening)} ${ledger.unit}. ${ledger.current_stock === ledger.ledger_balance ? "Matches recorded stock." : `Recorded stock is ${formatNumeric(ledger.current_stock)} ${ledger.unit}. Reconciliation required.`}`}
        </p>
        {count ? <div className="space-y-1 text-sm text-slate-700">
          <p>Pending physical count {formatNumeric(count.counted)} {ledger.unit}. Ledger at count {formatNumeric(count.ledger_before)} {ledger.unit}. Recorded stock at count {formatNumeric(count.recorded_before)} {ledger.unit}.</p>
          <p>{count.reason}</p>
          {!count.can_approve ? <p>A second person must approve this count.</p> : null}
        </div> : null}
        {showForm ? <form onSubmit={event => { event.preventDefault(); if (!count) void save(); }} className="max-w-lg space-y-3">
          {!count ? <label className="block text-sm font-semibold">Actual quantity counted ({ledger.unit})
            <input className="form-input mt-1 w-full" inputMode="decimal" maxLength={30} required value={quantity} onChange={event => setQuantity(event.target.value)} />
          </label> : null}
          <label className="block text-sm font-semibold">{count ? "Review note" : "Count evidence"}
            <textarea className="form-input mt-1 w-full" minLength={10} maxLength={2000} value={note} onChange={event => setNote(event.target.value)} required />
          </label>
          {count ? <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={saving || note.trim().length < 10 || !count.can_approve} onClick={() => void save("approved")}>Approve count</Button>
            <Button type="button" variant="secondary" disabled={saving || note.trim().length < 10} onClick={() => void save("rejected")}>Reject count</Button>
          </div> : <Button type="submit" disabled={saving || !quantity.trim() || note.trim().length < 10 || ledger.ledger_balance === null}>Submit count</Button>}
        </form> : null}
      </>}
    </section>
  );
}
