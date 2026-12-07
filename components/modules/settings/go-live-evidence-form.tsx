"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { recordGoLiveEvidenceAction } from "@/lib/actions/go-live-readiness";

export function GoLiveEvidenceForm({ checkKey, label, previousId, today }: {
  checkKey: string;
  label: string;
  previousId: string | null;
  today: string;
}) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const request = useRef<{ fingerprint: string; id: string } | null>(null);

  function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const passed = values.get("outcome") === "passed";
    const checkedOn = String(values.get("checkedOn") ?? "");
    const reference = String(values.get("reference") ?? "").trim();
    const fingerprint = JSON.stringify([previousId, passed, checkedOn, reference]);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
    const id = request.current.id;
    setError(null);
    startTransition(async () => {
      try {
        const result = await recordGoLiveEvidenceAction({ id, previousId, checkKey, passed, checkedOn, reference });
        if (!result.success) {
          setError(result.error);
          return;
        }
        form.reset();
        router.refresh();
      } catch {
        setError("The result could not be confirmed. Retry with the same details.");
      }
    });
  }

  return <details className="mt-2 text-sm">
    <summary className="w-fit cursor-pointer rounded py-2 font-semibold text-orange focus-visible:outline-orange" aria-label={`Record result for ${label}`}>
      {previousId ? "Record a new result" : "Record result"}
    </summary>
    <form onSubmit={record} aria-label={`Evidence for ${label}`} className="mt-2 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="min-w-0 space-y-1"><span className="form-label">Outcome</span>
          <select name="outcome" className="form-input" required defaultValue="" disabled={busy}>
            <option value="" disabled>Choose an outcome</option>
            <option value="passed">Passed</option><option value="open">Needs attention</option>
          </select>
        </label>
        <label className="min-w-0 space-y-1"><span className="form-label">Check date</span>
          <input type="date" name="checkedOn" className="form-input min-w-0" required defaultValue={today} max={today} disabled={busy} />
        </label>
      </div>
      <label className="block space-y-1"><span className="form-label">Evidence reference</span>
        <input name="reference" className="form-input" required minLength={5} maxLength={500} disabled={busy} />
      </label>
      {error ? <p role="alert" className="font-medium text-rose-700">{error}</p> : null}
      <Button type="submit" disabled={busy}>{busy ? "Saving result" : "Save result"}</Button>
    </form>
  </details>;
}
