"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { startQualitySampleRetestAction } from "@/lib/actions/quality-evidence";

export function SampleRetestForm({ sampleId }: { sampleId: string }) {
  const router = useRouter();
  const requestId = useRef<string | null>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function start(reason: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    requestId.current ??= crypto.randomUUID();
    setBusy(true);
    setError("");
    try {
      const result = await startQualitySampleRetestAction({ sampleId, requestId: requestId.current, reason });
      if (result.success) router.push(`/quality/samples/${result.id}`);
      else setError(result.error);
    } catch {
      setError("The retest outcome could not be confirmed. Retry with the same explanation.");
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  return <form className="space-y-3 rounded-2xl border bg-white p-4 sm:p-5" onSubmit={(event) => {
    event.preventDefault();
    void start(String(new FormData(event.currentTarget).get("reason") ?? ""));
  }}>
    <h2 className="text-lg font-bold">Retest a failed sample</h2>
    <p className="text-sm text-slate-700">Record what was checked or corrected before repeating the original readings.</p>
    <label className="block space-y-1 text-sm font-semibold">Retest explanation
      <textarea name="reason" className="form-input min-h-20" required minLength={8} maxLength={300} disabled={busy} />
    </label>
    {error ? <p role="alert" className="text-sm text-red-800">{error}</p> : null}
    <Button disabled={busy}>{busy ? "Starting retest..." : "Start linked retest"}</Button>
  </form>;
}
