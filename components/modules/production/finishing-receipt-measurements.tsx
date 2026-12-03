"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { recordSharedFinishingMeasurementsAction } from "@/lib/actions/finishing";

export function FinishingReceiptMeasurements({ lot, version, issuedPieces, issuedMetres }: {
  lot: string; version: string; issuedPieces: number; issuedMetres: number;
}) {
  const router = useRouter();
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(data: FormData) {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await recordSharedFinishingMeasurementsAction({ lot, version, pieces: data.get("pieces"),
        length: data.get("metres"), reference: data.get("reference") });
      if (result.success) router.refresh();
      else setError(result.error);
    } catch {
      setError("Measurement confirmation is unavailable. Retry with the same values.");
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return <form action={save} className="space-y-3">
    <p>Record the accepted pieces and metres before packing this lot.</p>
    <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-3">
      <label>Accepted pieces<input required className="form-input" name="pieces" type="number" min="1" max={issuedPieces} step="1" /></label>
      <label>Accepted metres<input required className="form-input" name="metres" type="number" min="0.001" max={issuedMetres} step="0.001" /></label>
      <label>Receipt evidence<input required className="form-input" name="reference" minLength={5} maxLength={500} /></label>
    </fieldset>
    <Button type="submit" disabled={saving}>{saving ? "Recording..." : "Confirm accepted measurements"}</Button>
    {error ? <p role="alert">{error}</p> : null}
  </form>;
}
