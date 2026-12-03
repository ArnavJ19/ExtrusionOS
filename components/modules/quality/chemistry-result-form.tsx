"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { recordApprovedChemistryAction } from "@/lib/actions/fs-foundation";
import { evaluateAlloyChemistry, type ApprovedAlloySpecification } from "@/lib/quality/alloy-specifications";

type Readings = { composition: Record<string, number>; sample_stage: "melt" | "cast" | "retest"; reference: string; notes: string };
export function ChemistryResultForm({ batchId, specification }: { batchId: string; specification: ApprovedAlloySpecification }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ReturnType<typeof evaluateAlloyChemistry> | null>(null);
  const [recorded, setRecorded] = useState(false);
  const requestId = useRef<string | null>(null);
  const { register, handleSubmit, reset, formState: { isSubmitting } } = useForm<Readings>({ defaultValues: { composition: {}, sample_stage: "cast", reference: "", notes: "" } });
  return <form className="space-y-4" onSubmit={event => { void handleSubmit(async values => {
    setError(null); setRecorded(false);
    const checked = evaluateAlloyChemistry(specification.limits, values.composition);
    setPreview(checked);
    if (checked.result === "invalid") return;
    try {
      requestId.current ??= crypto.randomUUID();
      const result = await recordApprovedChemistryAction({ ...values, batch_id: batchId, specification_id: specification.id, request_id: requestId.current });
      if (!result.success) return setError(result.error);
      setRecorded(true);
      router.refresh();
    } catch { setError("The result could not be confirmed. Reload and check the test history before retrying."); }
  })(event); }}>
    <p className="text-sm text-neutral-600">{specification.alloy}, revision {specification.revision}. {specification.source_reference}. The database determines pass or fail and records the specification used. A failed result is retained and blocks release.</p>
    <div className="grid gap-3 sm:grid-cols-3">{Object.entries(specification.limits).map(([element, range]) => <label className="space-y-1" key={element}>
      <span className="form-label">{element} % ({range.min} to {range.max})</span>
      <input className="form-input" type="number" min="0" max="100" step="any" required {...register(`composition.${element}`, { valueAsNumber: true })} />
    </label>)}</div>
    <label className="block space-y-1"><span className="form-label">Sample stage</span><select className="form-input" {...register("sample_stage")}><option value="melt">Melt</option><option value="cast">Cast</option><option value="retest">Retest</option></select></label>
    <label className="block space-y-1"><span className="form-label">Spectrometer reference</span><input className="form-input" {...register("reference")} maxLength={200} /></label>
    <label className="block space-y-1"><span className="form-label">Notes</span><textarea className="form-input" {...register("notes")} maxLength={2000} /></label>
    {preview ? <div role="status" className="rounded-xl border p-3 text-sm"><p className="font-bold">Calculated result: {preview.result}</p>{preview.problems.map(problem => <p key={problem}>{problem}</p>)}</div> : null}
    {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
    {recorded ? <p role="status" className="text-sm font-semibold text-green-800">Chemistry recorded. Review its database result in the test history before approval.</p> : null}
    <Button type="submit" disabled={isSubmitting || recorded}>{isSubmitting ? "Recording..." : "Record measured chemistry"}</Button>
    {recorded ? <Button type="button" variant="secondary" onClick={() => {
      requestId.current = null; setRecorded(false); setPreview(null); setError(null);
      reset({ composition: {}, sample_stage: "retest", reference: "", notes: "" });
    }}>Record another sample</Button> : null}
  </form>;
}
