"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SearchableSelect, type SearchableSelectOption } from "@/components/ui/searchable-select";
import { lifecycleAction } from "@/lib/actions/lifecycle";
import { LABEL_FIELDS, canUseLifecycleAction, lifecycleLookupSchema, type LifecycleAction, type LifecycleMutation } from "@/lib/workflow/lifecycle";
import { MAX_MERGE, MAX_OUTPUTS, MAX_TRANCHES, buildLifecycleMutation, lifecycleFieldVisible, type LifecycleField as Field } from "@/lib/workflow/lifecycle-form";
import { useLifecycleAction } from "./action-center";
import { LIFECYCLE_ACTION_FORMS } from "./action-forms";

function Lookup({ field, value, disabled, inputId, context, filter, onChange }: { field: Field; value: string; disabled: boolean; inputId: string; context?: string; filter?: string; onChange: (value: string) => void }) {
  const [options, setOptions] = useState<SearchableSelectOption[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const waiting = Boolean((field.contextKey && !context) || (field.filterKey && !filter));
  useEffect(() => {
    const version = ++generation.current;
    let live = true;
    if (waiting) { setOptions([]); setLoading(false); setError(""); return; }
    setLoading(true); setError("");
    const scope = { ...(context ? { context_id: context } : {}), ...(filter ? { filter } : {}) };
    const timer = setTimeout(async () => {
      try {
        const result = await lifecycleAction({ command: "lookup", kind: field.lookup, search: query, ...scope });
        const selected = value ? await lifecycleAction({ command: "lookup", kind: field.lookup, selected_id: value, ...scope }) : null;
        if (!live || version !== generation.current) return;
        if (!result.success) throw new Error(result.error);
        if (selected && !selected.success) throw new Error(selected.error);
        const list = lifecycleLookupSchema.parse(result.data);
        const exact = selected?.success ? lifecycleLookupSchema.parse(selected.data) : [];
        setOptions([...new Map([...exact, ...list].map(row => [row.value, { value: row.value, label: row.label, description: row.context }])).values()]);
        if (value && !exact.some(row => row.value === value)) setError("The selected record is no longer eligible. Clear it and choose a current record.");
      } catch (cause) { if (live && version === generation.current) setError(cause instanceof Error ? cause.message : "Lookup unavailable. Retry."); }
      finally { if (live && version === generation.current) setLoading(false); }
    }, 180);
    return () => { live = false; clearTimeout(timer); };
  }, [field.lookup, query, value, retry, context, filter, waiting]);
  return <SearchableSelect inputId={inputId} ariaLabel={field.label} value={value} options={options} disabled={disabled || waiting} onChange={onChange} onSearchChange={setQuery} searching={loading}
    error={error} onRetry={() => setRetry(previous => previous + 1)} placeholder={waiting ? "Choose the record above first" : `Search ${field.label.toLowerCase()}`} />;
}

export function LifecycleMutationForm({ action, role, fixed = {}, initial = {}, title }: { action: LifecycleAction; role: string; fixed?: Record<string, unknown>; initial?: Record<string, string>; title?: string }) {
  const descriptor = LIFECYCLE_ACTION_FORMS[action];
  const id = useId();
  const { locked, review } = useLifecycleAction();
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [rows, setRows] = useState({ tranches: 1, outputs: 2, stock: 2 });
  const [error, setError] = useState("");
  const [errorField, setErrorField] = useState<string | null>(null);
  if (!canUseLifecycleAction(role, action)) return null;
  const fields = [...descriptor.fields.filter(field => !(field.key in fixed)), { key: "note", label: "Reason or supporting evidence", type: "note" as const, max: 500 }];
  const shown = fields.filter(field => lifecycleFieldVisible(field, values, fixed));
  function update(field: string, value: string) { setValues(current => ({ ...current, [field]: value })); setError(""); setErrorField(null); }
  async function submit() {
    const parsed = buildLifecycleMutation(action, fields, values, fixed);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]; const key = String(issue?.path[0] ?? "note");
      setError(issue?.message ?? "Review these details."); setErrorField(key);
      document.getElementById(`${id}-${key}`)?.focus(); return;
    }
    await review(parsed.data as LifecycleMutation);
  }
  const invalid = (key: string) => ({ "aria-invalid": errorField === key || undefined, "aria-describedby": errorField === key ? `${id}-error` : undefined });
  const add = (key: keyof typeof rows, max: number, label: string) => rows[key] < max ? <Button type="button" variant="secondary" onClick={() => setRows(current => ({ ...current, [key]: current[key] + 1 }))}>{label}</Button> : null;
  const input = (key: string, label: string, props: Record<string, unknown> = {}) => <label className="min-w-0 space-y-1"><span className="text-sm font-semibold">{label}</span>
    <input className="form-input" value={values[key] ?? ""} onChange={event => update(key, event.target.value)} {...props} /></label>;
  return <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <h3 className="font-bold text-slate-900">{title ?? descriptor.title}</h3>
    <fieldset disabled={locked} className="grid min-w-0 gap-4 sm:grid-cols-2">
      {shown.map(field => {
        const wide = ["note", "tranches", "outputs", "stock_list", "label_fields"].includes(field.type ?? "");
        if (field.type === "tranches") return <fieldset key={field.key} id={`${id}-tranches`} tabIndex={-1} className="min-w-0 space-y-3 sm:col-span-2" {...invalid("tranches")}><legend className="form-label">{field.label}</legend>
          {Array.from({ length: rows.tranches }, (_, index) => <div key={index} className="grid gap-3 sm:grid-cols-2">{input(`tranche:${index}:date`, `Part ${index + 1} date`, { type: "date" })}
            {input(`tranche:${index}:kg`, `Part ${index + 1} kg`, { type: "number", inputMode: "decimal", step: "0.001", min: 0.001 })}</div>)}
          {add("tranches", MAX_TRANCHES, "Add a delivery part")}{field.help ? <p className="text-xs text-slate-600">{field.help}</p> : null}</fieldset>;
        if (field.type === "outputs") return <fieldset key={field.key} id={`${id}-outputs`} tabIndex={-1} className="min-w-0 space-y-3 sm:col-span-2" {...invalid("outputs")}><legend className="form-label">{field.label}</legend>
          {Array.from({ length: rows.outputs }, (_, index) => <div key={index} className="grid gap-3 sm:grid-cols-3">{input(`output:${index}:bundle_number`, `Bundle ${index + 1} tag`, { maxLength: 40, autoCapitalize: "characters" })}
            {input(`output:${index}:pieces`, "Pieces", { type: "number", inputMode: "numeric", step: "1", min: 1 })}{input(`output:${index}:kg`, "Net kg", { type: "number", inputMode: "decimal", step: "0.001", min: 0.001 })}</div>)}
          {add("outputs", MAX_OUTPUTS, "Add a new bundle")}{field.help ? <p className="text-xs text-slate-600">{field.help}</p> : null}</fieldset>;
        if (field.type === "stock_list") return <fieldset key={field.key} id={`${id}-${field.key}`} tabIndex={-1} className="min-w-0 space-y-3 sm:col-span-2" {...invalid(field.key)}><legend className="form-label">{field.label}</legend>
          {Array.from({ length: rows.stock }, (_, index) => <div key={index} className="space-y-1"><span className="text-sm font-semibold">Bundle {index + 1}</span>
            <Lookup field={{ key: `stock:${index}`, label: `Bundle ${index + 1}`, lookup: "stock" }} value={values[`stock:${index}`] ?? ""} disabled={locked} inputId={`${id}-stock-${index}`} onChange={value => update(`stock:${index}`, value)} /></div>)}
          {add("stock", MAX_MERGE, "Add another bundle")}</fieldset>;
        if (field.type === "label_fields") return <fieldset key={field.key} id={`${id}-${field.key}`} tabIndex={-1} className="min-w-0 space-y-2 sm:col-span-2" {...invalid(field.key)}><legend className="form-label">{field.label}</legend>
          <div className="grid gap-2 sm:grid-cols-2">{Object.entries(LABEL_FIELDS).map(([key, label]) => <label key={key} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="h-5 w-5" checked={values[`label:${key}`] === "true"} onChange={event => update(`label:${key}`, event.target.checked ? "true" : "")} />{label}</label>)}</div>
          <p className="text-xs text-slate-600">Prices, costs, margins and internal notes cannot be printed on a label.</p></fieldset>;
        return <div key={field.key} className={`min-w-0 space-y-1 ${wide ? "sm:col-span-2" : ""}`}>
          <label htmlFor={`${id}-${field.key}`} className="form-label">{field.label}{field.optional ? " (optional)" : ""}</label>
          {field.lookup ? <Lookup field={field} value={values[field.key] ?? ""} disabled={locked} inputId={`${id}-${field.key}`} context={field.contextKey ? String(fixed[field.contextKey] ?? values[field.contextKey] ?? "") || undefined : undefined}
              filter={field.filterKey ? String(fixed[field.filterKey] ?? values[field.filterKey] ?? "") || undefined : field.filter} onChange={value => update(field.key, value)} />
            : field.options || field.type === "boolean" ? <select id={`${id}-${field.key}`} className="form-input" value={values[field.key] ?? ""} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)}>
                <option value="" disabled={!field.optional}>{field.optional ? "Not applicable" : "Choose"}</option>{Object.entries(field.options ?? { true: "Yes", false: "No" }).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            : field.type === "note" ? <textarea id={`${id}-${field.key}`} className="form-input min-h-24" value={values[field.key] ?? ""} maxLength={field.max ?? 500} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)} />
            : <input id={`${id}-${field.key}`} className="form-input" type={field.type === "date" ? "date" : field.type === "number" ? "number" : "text"} inputMode={field.type === "number" ? "decimal" : undefined}
                step={field.step} min={field.min} max={field.type === "number" ? field.max : undefined} maxLength={field.type === "number" || field.type === "date" ? undefined : field.max ?? 160}
                value={values[field.key] ?? ""} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)} />}
          {field.help ? <p className="text-xs text-slate-600">{field.help}</p> : null}
        </div>;
      })}
    </fieldset>
    {error ? <p id={`${id}-error`} role="alert" className="text-sm font-semibold text-red-800">{error}</p> : null}
    <p className="text-xs text-slate-500">Review the server-generated consequence before confirming. Only a confirmed database result completes the action.</p>
    <Button type="submit" disabled={locked}>Review this action</Button>
  </form>;
}
