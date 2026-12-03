"use client";

import { useId } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";

type ChemistryField = "element" | "min" | "max";
const fields = { element: "Element", min: "Minimum %", max: "Maximum %" } as const;

export function HeatChemistryFields({ rows, source, altered, error, add, update, remove }: {
  rows: { element: string; min: string | number; max: string | number }[];
  source?: string;
  altered: boolean;
  error?: string | null;
  add: () => void;
  update: (index: number, field: ChemistryField, value: string) => void;
  remove: (index: number) => void;
}) {
  const id = useId();
  return <section aria-labelledby={`${id}-title`} className="mt-6 space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <h3 id={`${id}-title`} className="text-sm font-black text-slate-950">Alloy chemistry</h3>
        <p className="mt-1 text-sm text-slate-700">These ranges guide planning. Release uses the approved revision and the recorded measurements.</p>
        {error ? <p role="alert" className="mt-2 text-sm font-semibold text-amber-900">{error}</p> : null}
        {source ? <p className="mt-1 break-words text-sm text-slate-700">{source}</p> : null}
      </div>
      <Button type="button" variant="secondary" onClick={add}><Plus className="h-4 w-4" aria-hidden="true" /> Add element</Button>
    </div>
    {altered ? <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-900">The changed planning ranges will be saved with this heat.</p> : null}
    {rows.map((row, index) => <fieldset key={index} className="grid items-end gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-[1.2fr_1fr_1fr_auto]">
      <legend className="sr-only">Chemistry line {index + 1}</legend>
      {(Object.keys(fields) as ChemistryField[]).map(field => <label key={field} className="space-y-1">
        <span className="form-label">{fields[field]}</span>
        <input className="form-input" type={field === "element" ? "text" : "number"} step={field === "element" ? undefined : "0.001"}
          value={row[field]} onChange={event => update(index, field, event.target.value)} />
      </label>)}
      <Button type="button" variant="ghost" aria-label={`Remove chemistry line ${index + 1}`} onClick={() => remove(index)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
    </fieldset>)}
    {rows.length === 0 ? <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-700">No standard ranges are available for this alloy. Add an element to record a planning range.</p> : null}
  </section>;
}
