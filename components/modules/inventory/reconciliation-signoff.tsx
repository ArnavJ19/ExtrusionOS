"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { verifyCustodyOpeningAction } from "@/lib/actions/custody-verification";

type Signoff = { kind: "billet"; id: string } | {
  kind: "finished"; id: string; latestEventId: string | null; custody: string;
};

export function ReconciliationSignoff(props: Signoff) {
  const router = useRouter();
  const requestId = useRef<string>(null);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);

  async function sign(data: FormData) {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError("");
    setStatus("");
    requestId.current ??= crypto.randomUUID();
    try {
      const result = await verifyCustodyOpeningAction({ ...props, requestId: requestId.current,
        evidence: data.get("evidence"), signedOn: data.get("signedOn"), weight: data.get("weight"), pieces: data.get("pieces"),
        ...(props.kind === "billet" ? { available: data.get("available") } : { length: data.get("length") }) });
      if (!result.success) setError(result.error);
      else {
        requestId.current = null;
        setStatus(result.state === "reconciled" ? "Signed count reconciled." : "Signed discrepancy saved for review.");
        router.refresh();
      }
    } catch {
      setError("Could not confirm the signed count. Retry with the same evidence.");
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return <details className="mt-2 text-sm">
    <summary className="cursor-pointer font-semibold underline">{props.kind === "finished" ? "Sign a measured count" : "Verify measured billet lot"}</summary>
    <form action={sign} className="mt-3 space-y-3">
      <label className="block"><span className="form-label">Signed count date</span><input className="form-input" name="signedOn" type="date" required /></label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label><span className="form-label">Measured total kg</span><input className="form-input" name="weight" type="number" min="0" step="0.001" required /></label>
        <label><span className="form-label">Counted pieces</span><input className="form-input" name="pieces" type="number" min="0" step="1" required /></label>
        <label><span className="form-label">{props.kind === "billet" ? "Available kg" : "Measured metres"}</span>
          <input className="form-input" name={props.kind === "billet" ? "available" : "length"} type="number" min="0" step="0.001" required /></label>
      </div>
      <label className="block"><span className="form-label">Count sheet or source document</span><textarea className="form-input" name="evidence" minLength={10} maxLength={2000} required /></label>
      {error ? <p role="alert" className="text-red-700">{error}</p> : null}
      {status ? <p role="status">{status}</p> : null}
      <Button type="submit" disabled={saving}>{saving ? "Verifying..." : "Sign verification"}</Button>
    </form>
  </details>;
}
