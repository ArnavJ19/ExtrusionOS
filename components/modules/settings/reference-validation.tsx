"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { validateReferenceRepairsAction } from "@/lib/actions/fs-reference-health";

export function ReferenceValidation() {
  const router = useRouter();
  const lock = useRef(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return <form className="space-y-3 rounded-2xl border bg-white p-4" onSubmit={async event => {
    event.preventDefault();
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try {
      const result = await validateReferenceRepairsAction(reason);
      setMessage(result.success ? `${result.data.validated.length} constraints validated; ${result.data.pending.length} retain unresolved history. Maintenance mapping still requires an authoritative target.` : result.error);
      if (result.success) router.refresh();
    } catch { setMessage("Validation outcome could not be confirmed. Reload reference health."); }
    finally { lock.current = false; setBusy(false); }
  }}><h2 className="font-bold">Validate reconciled history</h2><p className="text-sm text-slate-600">After reviewing the source records, validate clean constraints. Unresolved history stays intact and remains listed.</p>
    <label className="block text-sm">Reconciliation evidence<textarea className="form-input mt-1" required minLength={10} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} /></label>
    <Button disabled={busy}>{busy ? "Checking references..." : "Validate clean references"}</Button>{message ? <p role="status" className="text-sm">{message}</p> : null}
  </form>;
}
