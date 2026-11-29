"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { recordFormulaSignoff } from "@/lib/actions/sales-demand";
import { formatDate } from "@/lib/utils/format";

export type FormulaSignoffState = {
  version: number;
  fingerprint: string;
  signoff: { drawing_reference: string; sample_reference: string; note: string; signed_by: string; signed_at: string } | null;
};
const checks = {
  deductions: "Profile deductions",
  glass: "Glass clearances",
  hardware: "Hardware quantities",
  gaskets: "Gasket quantities"
} as const;

export function FormulaSignoff({ templateId, initial }: { templateId: string; initial: FormulaSignoffState }) {
  const [current, setCurrent] = useState(initial);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const result = await recordFormulaSignoff({ template_id: templateId, fingerprint: current.fingerprint,
        drawing_reference: String(form.get("drawing")), sample_reference: String(form.get("sample")), note: String(form.get("note")),
        checks: { deductions: form.has("deductions") as true, glass: form.has("glass") as true, hardware: form.has("hardware") as true, gaskets: form.has("gaskets") as true } });
      if (result.success) setCurrent(result.data);
      else setError(result.error);
    } finally { setPending(false); }
  }
  return <Card><CardHeader><h2 className="section-title">Engineering sign-off · Formula v{current.version}</h2></CardHeader>
    <CardContent className="space-y-3">
      {current.signoff ? <dl className="space-y-2 text-sm">
        <div><dt className="font-bold">Controlled drawing</dt><dd>{current.signoff.drawing_reference}</dd></div>
        <div><dt className="font-bold">Checked golden sample</dt><dd>{current.signoff.sample_reference}</dd></div>
        <div><dt className="font-bold">Signed by</dt><dd>{current.signoff.signed_by} · {formatDate(current.signoff.signed_at?.slice(0, 10))}</dd></div>
        <div><dt className="font-bold">Verification note</dt><dd>{current.signoff.note}</dd></div>
      </dl> : <form className="space-y-3" onSubmit={submit}>
        <p className="text-sm text-slate-600">Compare this saved formula with the controlled section drawing and a measured sample before signing.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-semibold">Drawing number and revision<input name="drawing" className="form-input" required minLength={5} maxLength={160} /></label>
          <label className="grid gap-1 text-sm font-semibold">Golden sample reference<input name="sample" className="form-input" required minLength={5} maxLength={160} /></label>
        </div>
        <fieldset className="grid gap-2 sm:grid-cols-2"><legend className="mb-2 text-sm font-bold">Verified against the drawing and sample</legend>
          {Object.entries(checks).map(([key, label]) => <label key={key} className="flex gap-2 text-sm"><input type="checkbox" name={key} required />{label}</label>)}
        </fieldset>
        <label className="grid gap-1 text-sm font-semibold">Verification note<textarea name="note" className="form-input" required minLength={10} maxLength={600} /></label>
        <Button disabled={pending}>Record engineering sign-off</Button>
      </form>}
      {error ? <p role="alert" className="text-sm font-semibold text-red-800">{error}</p> : null}
    </CardContent>
  </Card>;
}
