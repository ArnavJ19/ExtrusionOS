"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SearchableSelect, type SearchableSelectOption } from "@/components/ui/searchable-select";
import { specialistAction } from "@/lib/actions/specialist";
import { NOTELESS_ACTIONS, canUseSpecialistAction, specialistLookupSchema, type SpecialistAction, type SpecialistLookupKind, type SpecialistMutation } from "@/lib/workflow/specialist";
import { buildSpecialistMutation, specialistFieldVisible, type SpecialistColumn, type SpecialistField as Field } from "@/lib/workflow/specialist-form";
import { useSpecialistAction } from "./action-center";
import { SPECIALIST_ACTION_FORMS } from "./action-forms";

export function SpecialistLookup({ field, kind, parent, value, disabled, inputId, onChange }: { field: Pick<Field, "label" | "parentKey">; kind: SpecialistLookupKind; parent?: string; value: string; disabled: boolean; inputId: string; onChange: (value: string) => void }) {
  const [options, setOptions] = useState<SearchableSelectOption[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const waiting = Boolean(field.parentKey && !parent);
  useEffect(() => {
    const version = ++generation.current;
    let live = true;
    if (waiting) { setOptions([]); setLoading(false); setError(""); return; }
    setLoading(true); setError("");
    const scope = parent ? { parent_id: parent } : {};
    const timer = setTimeout(async () => {
      try {
        const result = await specialistAction({ command: "lookup", kind, search: query, ...scope });
        const selected = value ? await specialistAction({ command: "lookup", kind, selected_id: value, ...scope }) : null;
        if (!live || version !== generation.current) return;
        if (!result.success) throw new Error(result.error);
        if (selected && !selected.success) throw new Error(selected.error);
        const rows = specialistLookupSchema.parse(result.data);
        const exact = selected?.success ? specialistLookupSchema.parse(selected.data) : [];
        setOptions([...new Map([...exact, ...rows].map(row => [row.value, { value: row.value, label: row.label, description: row.context }])).values()]);
        if (value && !exact.some(row => row.value === value)) setError("The selected record is no longer available. Clear it and choose a current record.");
      } catch (cause) { if (live && version === generation.current) setError(cause instanceof Error ? cause.message : "Lookup unavailable. Retry."); }
      finally { if (live && version === generation.current) setLoading(false); }
    }, 180);
    return () => { live = false; clearTimeout(timer); };
  }, [kind, query, value, retry, parent, waiting]);
  return <SearchableSelect inputId={inputId} ariaLabel={field.label} value={value} options={options} disabled={disabled || waiting} onChange={onChange} onSearchChange={setQuery} searching={loading}
    error={error} onRetry={() => setRetry(previous => previous + 1)} placeholder={waiting ? "Choose the earlier field first" : `Search ${field.label.toLowerCase()}`} />;
}

const readRows = (value: string): Record<string, string>[] => { try { const parsed = JSON.parse(value || "[]"); return Array.isArray(parsed) ? parsed : []; } catch { return []; } };

/** Repeated entries (tests, agreement lines, input jobs, outcomes) kept as JSON text in the form. */
function RowsBuilder({ id, columns, value, disabled, fixedRows, onChange }: { id: string; columns: SpecialistColumn[]; value: string; disabled: boolean; fixedRows?: boolean; onChange: (value: string) => void }) {
  const rows = readRows(value);
  const set = (index: number, key: string, next: string) => onChange(JSON.stringify(rows.map((row, position) => position === index ? { ...row, [key]: next } : row)));
  return <div id={id} tabIndex={-1} className="space-y-3 rounded-xl border border-slate-200 p-3">
    {rows.length ? rows.map((row, index) => <fieldset key={index} className="grid gap-3 rounded-lg border border-slate-100 p-2 sm:grid-cols-2">
      <legend className="px-1 text-xs font-bold text-slate-600">Entry {index + 1}{fixedRows && row.label ? ` · ${row.label}` : ""}</legend>
      {columns.filter(column => !(fixedRows && column.key === "input_id")).map(column => <div key={column.key} className="min-w-0 space-y-1">
        <label htmlFor={`${id}-${index}-${column.key}`} className="form-label">{column.label}</label>
        {column.lookup ? <SpecialistLookup field={{ label: column.label }} kind={column.lookup} value={row[column.key] ?? ""} disabled={disabled} inputId={`${id}-${index}-${column.key}`} onChange={next => set(index, column.key, next)} />
          : <input id={`${id}-${index}-${column.key}`} className="form-input" type={column.type === "number" ? "number" : "text"} inputMode={column.type === "number" ? "decimal" : undefined} step={column.step} min={column.min}
              value={row[column.key] ?? ""} disabled={disabled} onChange={event => set(index, column.key, event.target.value)} />}
      </div>)}
      {!fixedRows ? <div className="sm:col-span-2"><Button type="button" variant="secondary" disabled={disabled} onClick={() => onChange(JSON.stringify(rows.filter((_, position) => position !== index)))}>Remove entry {index + 1}</Button></div> : null}
    </fieldset>) : <p className="text-sm text-slate-600">No entry added yet.</p>}
    {!fixedRows ? <Button type="button" variant="secondary" disabled={disabled || rows.length >= 20} onClick={() => onChange(JSON.stringify([...rows, {}]))}>Add an entry</Button> : null}
  </div>;
}

/** Several records from one lookup, for example the bundles on a transfer. */
function MultiLookup({ id, kind, label, value, disabled, onChange }: { id: string; kind: SpecialistLookupKind; label: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const [pick, setPick] = useState("");
  const [labels, setLabels] = useState<Record<string, string>>({});
  let ids: string[] = [];
  try { const parsed = JSON.parse(value || "[]"); if (Array.isArray(parsed)) ids = parsed; } catch { ids = []; }
  useEffect(() => {
    if (!pick) return;
    let live = true;
    void specialistAction({ command: "lookup", kind, selected_id: pick }).then(result => {
      if (!live || !result.success) return;
      const row = specialistLookupSchema.parse(result.data)[0];
      if (row) setLabels(current => ({ ...current, [row.value]: `${row.label} · ${row.context}` }));
    });
    return () => { live = false; };
  }, [pick, kind]);
  return <div id={id} tabIndex={-1} className="space-y-3 rounded-xl border border-slate-200 p-3">
    {ids.length ? <ol className="space-y-1 text-sm">{ids.map((entry, index) => <li key={entry} className="flex flex-wrap items-center justify-between gap-2"><span className="break-words">{index + 1}. {labels[entry] ?? entry}</span>
      <Button type="button" variant="secondary" disabled={disabled} onClick={() => onChange(JSON.stringify(ids.filter(item => item !== entry)))}>Remove</Button></li>)}</ol> : <p className="text-sm text-slate-600">Nothing added yet.</p>}
    <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end"><div className="min-w-0 space-y-1"><span className="form-label">Find {label.toLowerCase()}</span>
      <SpecialistLookup field={{ label }} kind={kind} value={pick} disabled={disabled} inputId={`${id}-pick`} onChange={setPick} /></div>
      <Button type="button" variant="secondary" disabled={disabled || !pick || ids.includes(pick) || ids.length >= 25} onClick={() => { onChange(JSON.stringify([...ids, pick])); setPick(""); }}>Add</Button></div>
  </div>;
}

export function SpecialistMutationForm({ action, role, fixed = {}, initial = {}, title, fixedRows }: { action: SpecialistAction; role: string; fixed?: Record<string, unknown>; initial?: Record<string, string>; title?: string; fixedRows?: boolean }) {
  const descriptor = SPECIALIST_ACTION_FORMS[action];
  const id = useId();
  const { locked, review } = useSpecialistAction();
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [error, setError] = useState("");
  const [errorField, setErrorField] = useState<string | null>(null);
  if (!canUseSpecialistAction(role, action)) return null;
  const noteless = NOTELESS_ACTIONS.includes(action);
  const fields = [...descriptor.fields.filter(field => !(field.key in fixed)), ...(noteless ? [] : [{ key: "note", label: "Reason or supporting evidence", type: "note" as const, max: 500 }])];
  const shown = fields.filter(field => specialistFieldVisible(field, values, fixed));
  function update(field: string, value: string) { setValues(current => ({ ...current, [field]: value })); setError(""); setErrorField(null); }
  async function submit() {
    // Rows given as fixed context (for example the inputs of a batch) carry hidden identities and display labels.
    const parsed = buildSpecialistMutation(action, fields, values, fixed);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]; const key = String(issue?.path[0] ?? "note");
      setError(issue?.message ?? "Review these details."); setErrorField(key);
      document.getElementById(`${id}-${key}`)?.focus(); return;
    }
    await review(parsed.data as SpecialistMutation);
  }
  const invalid = (key: string) => ({ "aria-invalid": errorField === key || undefined, "aria-describedby": errorField === key ? `${id}-error` : undefined });
  return <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <h3 className="font-bold text-slate-900">{title ?? descriptor.title}</h3>
    <fieldset disabled={locked} className="grid min-w-0 gap-4 sm:grid-cols-2">
      {shown.map(field => {
        const options = field.options;
        const current = values[field.key] ?? "";
        const wide = ["note", "multiline", "rows", "list", "multi"].includes(field.type ?? "");
        return <div key={field.key} className={`min-w-0 space-y-1 ${wide ? "sm:col-span-2" : ""}`}>
          <label htmlFor={`${id}-${field.key}`} className="form-label">{field.label}</label>
          {field.type === "multi" && field.lookup ? <MultiLookup id={`${id}-${field.key}`} kind={field.lookup} label={field.label} value={current} disabled={locked} onChange={value => update(field.key, value)} />
            : field.lookup ? <SpecialistLookup field={field} kind={field.lookup} parent={field.parentKey ? String(fixed[field.parentKey] ?? values[field.parentKey] ?? "") || undefined : undefined} value={current} disabled={locked} inputId={`${id}-${field.key}`} onChange={value => update(field.key, value)} />
            : field.type === "rows" ? <RowsBuilder id={`${id}-${field.key}`} columns={field.columns ?? []} value={current} disabled={locked} fixedRows={fixedRows} onChange={value => update(field.key, value)} />
            : field.type === "bool" && options ? <select id={`${id}-${field.key}`} className="form-input" value={current} required {...invalid(field.key)} onChange={event => update(field.key, event.target.value)}><option value="" disabled>Choose</option>
                {Object.entries(options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            : options ? <select id={`${id}-${field.key}`} className="form-input" value={current} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)}>
                <option value="" disabled={!field.optional}>{field.optional ? "Not applicable" : "Choose"}</option>{Object.entries(options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            : field.type === "note" || field.type === "multiline" ? <textarea id={`${id}-${field.key}`} className={`form-input ${field.type === "multiline" ? "min-h-48 font-mono text-sm" : "min-h-24"}`} value={current} maxLength={field.max ?? 1000} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)} />
            : <input id={`${id}-${field.key}`} className="form-input" type={field.type === "date" ? "date" : field.type === "datetime" ? "datetime-local" : field.type === "number" ? "number" : "text"}
                inputMode={field.type === "number" ? "decimal" : undefined} step={field.step} min={field.min} max={field.type === "number" ? field.max : undefined}
                maxLength={["number", "date", "datetime"].includes(field.type ?? "") ? undefined : field.max ?? 160} value={current} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)} />}
          {field.help ? <p className="text-xs text-slate-600">{field.help}</p> : null}
        </div>;
      })}
    </fieldset>
    {error ? <p id={`${id}-error`} role="alert" className="text-sm font-semibold text-red-800">{error}</p> : null}
    <p className="text-xs text-slate-500">Review the server-generated consequence before confirming. Only a confirmed database result completes the action.</p>
    <Button type="submit" disabled={locked}>Review this action</Button>
  </form>;
}
