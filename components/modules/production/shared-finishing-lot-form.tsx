"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { recordSharedFinishingLotAction } from "@/lib/actions/finishing";

type Allocation = { id: string; label: string; kg: number; pieces: number; metres: number };

export function SharedFinishingLotForm({ allocations }: { allocations: Allocation[] }) {
  const router = useRouter();
  const request = useRef<string | null>(null);
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState("");
  const [receipt, setReceipt] = useState("");
  const [error, setError] = useState("");
  const line = allocations.find(allocation => allocation.id === selected);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !line) return;
    submitting.current = true;
    setSaving(true);
    setError("");
    const form = event.currentTarget;
    const fields = new FormData(form);
    request.current ??= crypto.randomUUID();
    try {
      const result = await recordSharedFinishingLotAction({
        request: request.current, allocation: line.id, kg: fields.get("kg"), pieces: fields.get("pieces"),
        length: fields.get("metres"), reference: fields.get("reference")
      });
      if (result.success) {
        form.reset();
        setSelected("");
        request.current = null;
        setReceipt(result.jobId);
        router.refresh();
      } else setError(result.error);
    } catch {
      setError("Confirmation is unavailable. Retry with the same measurements.");
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return <details className="space-y-3 rounded-2xl border bg-white p-4">
    <summary className="cursor-pointer font-bold">Assign measured output to a finishing lot</summary>
    <form onSubmit={save} className="space-y-3 text-sm">
      <fieldset disabled={saving} className="space-y-3">
        <label className="block">Order line
          <select required className="form-input" value={selected} onChange={event => setSelected(event.target.value)}>
            <option value="">Choose a measured order line</option>
            {allocations.map(allocation => <option key={allocation.id} value={allocation.id}>{allocation.label}</option>)}
          </select>
        </label>
        {line ? <p>Measured press output {line.kg} kg, {line.pieces} pcs and {line.metres} m. Prior lots reduce the balance.</p> : null}
        <div className="grid gap-3 sm:grid-cols-3">
          <label>Issued kg<input required name="kg" type="number" min="0.001" step="0.001" className="form-input" /></label>
          <label>Issued pieces<input required name="pieces" type="number" min="1" step="1" className="form-input" /></label>
          <label>Issued metres<input required name="metres" type="number" min="0.001" step="0.001" className="form-input" /></label>
        </div>
        <label className="block">Weigh sheet or source document<input required name="reference" minLength={5} maxLength={500} className="form-input" /></label>
        <Button type="submit" disabled={!line}>{saving ? "Assigning lot..." : "Assign finishing lot"}</Button>
      </fieldset>
      {error ? <p role="alert">{error}</p> : null}
      {receipt ? <p role="status"><Link href={`/production/finishing/${receipt}`} className="font-semibold underline">Open the assigned finishing lot</Link></p> : null}
    </form>
  </details>;
}
