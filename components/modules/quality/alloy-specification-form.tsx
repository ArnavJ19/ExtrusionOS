"use client";

import { useState } from "react";
import { useForm, useFieldArray } from "react-hook-form";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { alloySpecDraftSchema } from "@/lib/quality/alloy-specifications";
import { createAlloySpecificationAction, approveAlloySpecificationAction } from "@/lib/actions/fs-foundation";

type Draft = z.input<typeof alloySpecDraftSchema>;
export function AlloySpecificationForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const { register, control, handleSubmit, formState: { errors, isSubmitting } } = useForm<Draft>({
    resolver: zodResolver(alloySpecDraftSchema), defaultValues: { alloy: "", source_reference: "", elements: [{ element: "", min: undefined, max: undefined }] }
  });
  const { fields, append, remove } = useFieldArray({ control, name: "elements" });
  return <form className="space-y-5" onSubmit={handleSubmit(async values => {
    setError(null);
    try {
      const result = await createAlloySpecificationAction(values);
      if (!result.success) return setError(result.error);
      router.push(`/quality/alloy-specifications/${result.data}`);
    } catch { setError("Could not save the specification. Retry after checking the connection."); }
  })}>
    <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">Enter the limits from Omalco&apos;s applicable standard. A different quality approver or owner must approve this revision before it can release a heat.</p>
    <label className="block space-y-1"><span className="form-label">Alloy designation used on the heat</span><input className="form-input" {...register("alloy")} aria-invalid={!!errors.alloy} /></label>
    <label className="block space-y-1"><span className="form-label">Standard, edition and approving authority</span><textarea className="form-input" rows={3} {...register("source_reference")} aria-invalid={!!errors.source_reference} /></label>
    <fieldset className="space-y-3"><legend className="font-bold">Element limits, percent by mass</legend>
      {fields.map((field, index) => <div key={field.id} className="grid gap-3 rounded-xl border border-neutral-200 p-3 sm:grid-cols-4">
        <label className="space-y-1"><span className="form-label">Element symbol</span><input className="form-input" {...register(`elements.${index}.element`)} aria-label={`Element ${index + 1}`} /></label>
        <label className="space-y-1"><span className="form-label">Minimum %</span><input className="form-input" type="number" step="any" min="0" max="100" {...register(`elements.${index}.min`, { valueAsNumber: true })} /></label>
        <label className="space-y-1"><span className="form-label">Maximum %</span><input className="form-input" type="number" step="any" min="0" max="100" {...register(`elements.${index}.max`, { valueAsNumber: true })} /></label>
        <Button type="button" variant="secondary" disabled={fields.length === 1 || isSubmitting} onClick={() => remove(index)}>Remove element {index + 1}</Button>
      </div>)}
      <Button type="button" variant="secondary" disabled={fields.length >= 64 || isSubmitting} onClick={() => append({ element: "", min: Number.NaN, max: Number.NaN })}>Add element</Button>
    </fieldset>
    {Object.keys(errors).length ? <p role="alert" className="text-sm font-semibold text-red-700">Check the alloy, standard reference and every element range. Elements must be unique, between 0 and 100%, and have minimum no greater than maximum.</p> : null}
    {error ? <p role="alert" className="text-sm font-semibold text-red-700">{error}</p> : null}
    <Button disabled={isSubmitting} type="submit">{isSubmitting ? "Saving draft..." : "Save for independent approval"}</Button>
  </form>;
}

export function ApproveAlloySpecification({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <div className="space-y-3">
    <label className="flex items-start gap-3"><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} /><span className="text-sm">I have checked every limit against the stated standard and approve this revision. It will supersede the current approved revision for this alloy.</span></label>
    {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
    <Button disabled={busy || !reviewed} onClick={async () => {
      setBusy(true); setError(null);
      try { const result = await approveAlloySpecificationAction(id); if (!result.success) setError(result.error); else router.refresh(); }
      catch { setError("Approval could not be confirmed. Reload before retrying."); }
      finally { setBusy(false); }
    }}>{busy ? "Approving..." : "Approve specification revision"}</Button>
  </div>;
}
