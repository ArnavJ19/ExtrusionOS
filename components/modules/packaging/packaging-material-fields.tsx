"use client";

import { useId } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SearchableSelect } from "@/components/ui/searchable-select";

export type PackagingDraftMaterial = { id: string; material_id: string; quantity_required: number };
type AvailableMaterial = { id: string; material_name: string; material_code: string; current_stock: number; unit: string };

export function PackagingMaterialFields({ rows, materials, loading, error, onRetry, onChange }: {
  rows: PackagingDraftMaterial[];
  materials: AvailableMaterial[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onChange: (rows: PackagingDraftMaterial[]) => void;
}) {
  const id = useId();
  const options = materials.map(material => ({ value: material.id, label: `${material.material_name} (${material.material_code}) · ${material.current_stock} ${material.unit} in stock` }));
  const update = (id: string, change: Partial<PackagingDraftMaterial>) => onChange(rows.map(row => row.id === id ? { ...row, ...change } : row));
  return <section aria-labelledby={`${id}-title`} className="mt-6 space-y-3 border-t border-slate-200 pt-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id={`${id}-title`} className="text-sm font-semibold text-slate-900">Packaging materials</h3>
      <Button type="button" variant="secondary" onClick={() => onChange([...rows, { id: crypto.randomUUID(), material_id: "", quantity_required: 1 }])}>
        <Plus className="h-4 w-4" aria-hidden="true" /> Add material
      </Button>
    </div>
    {loading ? <p role="status" className="text-sm text-slate-700">Loading materials...</p> : error ? <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
      <p className="font-semibold">Packaging material stock is unavailable.</p><p>{error}</p>
      <Button type="button" variant="secondary" className="mt-2" onClick={onRetry}>Retry material lookup</Button>
    </div> : rows.map((row, index) => <fieldset key={row.id} className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
      <legend className="sr-only">Packaging material {index + 1}</legend>
      <div className="space-y-1"><label htmlFor={`${id}-${row.id}`} className="form-label">Material</label>
        <SearchableSelect inputId={`${id}-${row.id}`} ariaLabel={`Material ${index + 1}`} value={row.material_id} options={options} onChange={material_id => update(row.id, { material_id })} />
      </div>
      <label className="space-y-1"><span className="form-label">Quantity required</span>
        <input className="form-input" type="number" min="0" step="0.001" value={row.quantity_required} onChange={event => update(row.id, { quantity_required: Number(event.target.value) })} />
      </label>
      <Button type="button" variant="ghost" aria-label={`Remove packaging material ${index + 1}`} onClick={() => onChange(rows.filter(item => item.id !== row.id))}>
        <Trash2 className="h-4 w-4" aria-hidden="true" />
      </Button>
    </fieldset>)}
    {!loading && !error && !rows.length ? <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-700">Add the materials required for this packaging job.</p> : null}
  </section>;
}
