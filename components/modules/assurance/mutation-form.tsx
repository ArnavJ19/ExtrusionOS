"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SearchableSelect, type SearchableSelectOption } from "@/components/ui/searchable-select";
import { assuranceAction } from "@/lib/actions/assurance";
import { CHANGE_FIELDS, assuranceLookupSchema, canUseAssuranceAction, type AssuranceAction, type AssuranceMutation } from "@/lib/workflow/assurance";
import { NUMERIC_CHANGES, buildAssuranceMutation, type AssuranceField as Field } from "@/lib/workflow/assurance-form";
import { useAssuranceAction } from "./action-center";
import { ASSURANCE_ACTION_FORMS } from "./action-forms";

function Lookup({ field, value, disabled, inputId, context, filter, onChange }: { field: Field; value: string; disabled: boolean; inputId: string; context?: string; filter?: string; onChange: (value: string) => void }) {
  const [options, setOptions] = useState<SearchableSelectOption[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  useEffect(() => {
    const version = ++generation.current;
    let live = true;
    setLoading(true); setError("");
    const scope = { ...(context ? { context_id: context } : {}), ...(filter ? { filter } : {}) };
    const timer = setTimeout(async () => {
      try {
        const result = await assuranceAction({ command: "lookup", kind: field.lookup, search: query, ...scope });
        const selected = value ? await assuranceAction({ command: "lookup", kind: field.lookup, selected_id: value, ...scope }) : null;
        if (!live || version !== generation.current) return;
        if (!result.success) throw new Error(result.error);
        if (selected && !selected.success) throw new Error(selected.error);
        const list = assuranceLookupSchema.parse(result.data);
        const exact = selected?.success ? assuranceLookupSchema.parse(selected.data) : [];
        setOptions([...new Map([...exact, ...list].map(row => [row.value, { value: row.value, label: row.label, description: row.context }])).values()]);
        if (value && !exact.some(row => row.value === value)) setError("The selected record is no longer eligible. Clear it and choose a current record.");
      } catch (cause) { if (live && version === generation.current) setError(cause instanceof Error ? cause.message : "Lookup unavailable. Retry."); }
      finally { if (live && version === generation.current) setLoading(false); }
    }, 180);
    return () => { live = false; clearTimeout(timer); };
  }, [field.lookup, query, value, retry, context, filter]);
  return <SearchableSelect inputId={inputId} ariaLabel={field.label} value={value} options={options} disabled={disabled} onChange={onChange} onSearchChange={setQuery} searching={loading} error={error} onRetry={() => setRetry(previous => previous + 1)} placeholder={`Search ${field.label.toLowerCase()}`} />;
}

/** SHA-256 of a local file, read in the browser only. */
async function fileChecksum(file: File) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export function AssuranceMutationForm({ action, role, fixed = {}, initial = {}, title, fieldOptions }: {
  action: AssuranceAction; role: string; fixed?: Record<string, unknown>; initial?: Record<string, string>; title?: string;
  fieldOptions?: Record<string, NonNullable<Field["options"]>>;
}) {
  const descriptor = ASSURANCE_ACTION_FORMS[action];
  const id = useId();
  const { locked, review } = useAssuranceAction();
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [error, setError] = useState("");
  const [errorField, setErrorField] = useState<string | null>(null);
  const [hashing, setHashing] = useState(false);
  if (!canUseAssuranceAction(role, action)) return null;
  const fields = [...descriptor.fields.filter(field => !(field.key in fixed)).map(field =>
    fieldOptions?.[field.key] ? { ...field, options: fieldOptions[field.key] } : field),
    { key: "note", label: "Reason or supporting evidence", type: "note" as const, max: 500 }];
  function update(field: string, value: string) { setValues(current => ({ ...current, [field]: value })); setError(""); setErrorField(null); }
  async function hash(file: File | undefined) {
    if (!file) return;
    setHashing(true);
    try { const checksum = await fileChecksum(file); setValues(current => ({ ...current, file_sha256: checksum, file_name: file.name })); setError(""); }
    catch { setError("This browser could not read the file to record its checksum."); setErrorField("file_sha256"); }
    finally { setHashing(false); }
  }
  async function submit() {
    const parsed = buildAssuranceMutation(action, fields, values, fixed);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]; const key = String(issue?.path[0] ?? "note");
      setError(issue?.message ?? "Review these details."); setErrorField(key);
      document.getElementById(`${id}-${key}`)?.focus(); return;
    }
    await review(parsed.data as AssuranceMutation);
  }
  const invalid = (key: string) => ({ "aria-invalid": errorField === key || undefined, "aria-describedby": errorField === key ? `${id}-error` : undefined });
  return <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <h3 className="font-bold text-slate-900">{title ?? descriptor.title}</h3>
    <fieldset disabled={locked || hashing} className="grid min-w-0 gap-4 sm:grid-cols-2">
      {fields.map(field => <div key={field.key} className={`min-w-0 space-y-1 ${field.type === "note" || field.type === "changes" || field.type === "billet_weights" ? "sm:col-span-2" : ""}`}>
        {field.type === "changes" ? <fieldset id={`${id}-changes`} tabIndex={-1} className="space-y-2" {...invalid("changes")}><legend className="form-label">{field.label}</legend>
          <div className="grid gap-3 sm:grid-cols-2">{Object.entries(CHANGE_FIELDS).map(([key, label]) => <label key={key} className="space-y-1"><span className="text-sm font-semibold">{label}</span>
            <input className="form-input" type={NUMERIC_CHANGES.has(key) ? "number" : "text"} inputMode={NUMERIC_CHANGES.has(key) ? "decimal" : undefined} step={key === "pieces_per_bundle" ? "1" : "0.001"}
              maxLength={NUMERIC_CHANGES.has(key) ? undefined : key === "packing_instruction" ? 500 : 40} value={values[`change:${key}`] ?? ""} onChange={event => update(`change:${key}`, event.target.value)} /></label>)}</div>
        </fieldset> : <>
        <label htmlFor={`${id}-${field.key}`} className="form-label">{field.label}{field.optional ? " (optional)" : ""}</label>
        {field.lookup ? <Lookup field={field} value={values[field.key] ?? ""} disabled={locked} inputId={`${id}-${field.key}`} context={field.contextKey ? String(fixed[field.contextKey] ?? values[field.contextKey] ?? "") || undefined : undefined}
            filter={field.filterKey ? String(fixed[field.filterKey] ?? values[field.filterKey] ?? "") || undefined : undefined} onChange={value => update(field.key, value)} />
          : field.type === "file_hash" ? <><input id={`${id}-${field.key}`} className="form-input" type="file" accept=".pdf,.dwg,.dxf,.png,.jpg,.jpeg" {...invalid(field.key)} onChange={event => void hash(event.target.files?.[0])} />
            <p className="break-all text-xs text-slate-600">{hashing ? "Reading the file…" : values.file_sha256 ? `Checksum ${values.file_sha256.slice(0, 16)}… for ${values.file_name}` : "No file chosen."}</p></>
          : field.options || field.type === "boolean" ? <select id={`${id}-${field.key}`} className="form-input" value={values[field.key] ?? ""} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)}>
              <option value="" disabled={!field.optional}>{field.optional ? "Not applicable" : "Choose"}</option>{Object.entries(field.options ?? { true: "Yes", false: "No" }).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          : field.type === "note" || field.type === "billet_weights" ? <textarea id={`${id}-${field.key}`} className="form-input min-h-24" value={values[field.key] ?? ""} maxLength={field.max ?? 500} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)} />
          : <input id={`${id}-${field.key}`} className="form-input" type={field.type === "instant" ? "datetime-local" : field.type === "date" ? "date" : field.type === "number" ? "number" : "text"} inputMode={field.type === "number" ? "decimal" : undefined}
              step={field.step} min={field.min} max={field.type === "number" ? field.max : undefined} maxLength={field.type === "number" || field.type === "date" || field.type === "instant" ? undefined : field.max ?? 160}
              value={values[field.key] ?? ""} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)} />}
        </>}
        {field.help ? <p className="text-xs text-slate-600">{field.help}</p> : null}
      </div>)}
    </fieldset>
    {error ? <p id={`${id}-error`} role="alert" className="text-sm font-semibold text-red-800">{error}</p> : null}
    <p className="text-xs text-slate-500">Review the server-generated consequence before confirming. Only a confirmed database result completes the action.</p>
    <Button type="submit" disabled={locked || hashing}>Review this action</Button>
  </form>;
}
