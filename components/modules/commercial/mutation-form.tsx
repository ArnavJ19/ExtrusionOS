"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SearchableSelect, type SearchableSelectOption } from "@/components/ui/searchable-select";
import { commercialAction } from "@/lib/actions/commercial";
import { NOTELESS_ACTIONS, SCENARIO_KINDS, canUseCommercialAction, commercialLookupSchema, type CommercialAction, type CommercialMutation, type ScenarioChange } from "@/lib/workflow/commercial";
import { buildCommercialMutation, commercialFieldVisible, type CommercialField as Field } from "@/lib/workflow/commercial-form";
import { useCommercialAction } from "./action-center";
import { COMMERCIAL_ACTION_FORMS } from "./action-forms";

export function CommercialLookup({ field, kind, parent, value, disabled, inputId, onChange }: { field: Pick<Field, "label" | "parentKey">; kind: NonNullable<Field["lookup"]>; parent?: string; value: string; disabled: boolean; inputId: string; onChange: (value: string) => void }) {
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
        const result = await commercialAction({ command: "lookup", kind, search: query, ...scope });
        const selected = value ? await commercialAction({ command: "lookup", kind, selected_id: value, ...scope }) : null;
        if (!live || version !== generation.current) return;
        if (!result.success) throw new Error(result.error);
        if (selected && !selected.success) throw new Error(selected.error);
        const rows = commercialLookupSchema.parse(result.data);
        const exact = selected?.success ? commercialLookupSchema.parse(selected.data) : [];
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

const describe = (change: ScenarioChange) => change.type === "machine_down" ? `Press down from ${change.from_date} for ${change.days} day(s)` : change.type === "extra_shift" ? `Extra ${change.kg} kg on ${change.date}`
  : change.type === "urgent_order" ? `Urgent order of ${change.kg} kg due ${change.due_date}` : change.type === "die_failure" ? `The die of one job fails from ${change.from_date} for ${change.days} day(s)`
  : change.type === "billet_shortage" ? `No ${change.alloy} billet from ${change.from_date} for ${change.days} day(s)` : change.type === "due_date_change" ? `One job's delivery date moves to ${change.due_date}`
  : `Receipt delayed ${change.days} day(s) for one job`;

/** NOV-024: builds the list of hypothetical changes one at a time; the value is kept as JSON text in the form. */
function ChangesBuilder({ id, value, disabled, onChange }: { id: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const [kind, setKind] = useState<ScenarioChange["type"]>("machine_down");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState("");
  let changes: ScenarioChange[] = [];
  try { const parsed = JSON.parse(value || "[]"); if (Array.isArray(parsed)) changes = parsed; } catch { changes = []; }
  const set = (key: string, next: string) => { setDraft(current => ({ ...current, [key]: next })); setProblem(""); };
  function add() {
    const number = (key: string) => Number(draft[key]);
    const next = kind === "machine_down" ? { type: kind, machine_id: draft.machine_id, from_date: draft.from_date, days: number("days") }
      : kind === "extra_shift" ? { type: kind, machine_id: draft.machine_id, date: draft.date, kg: number("kg") }
      : kind === "urgent_order" ? { type: kind, machine_id: draft.machine_id, kg: number("kg"), due_date: draft.due_date }
      : kind === "die_failure" ? { type: kind, job_id: draft.job_id, from_date: draft.from_date, days: number("days") }
      : kind === "billet_shortage" ? { type: kind, alloy: draft.alloy?.trim(), from_date: draft.from_date, days: number("days") }
      : kind === "due_date_change" ? { type: kind, job_id: draft.job_id, due_date: draft.due_date } : { type: kind, job_id: draft.job_id, days: number("days") };
    if (Object.values(next).some(entry => entry === undefined || entry === "" || Number.isNaN(entry))) { setProblem("Complete every field of this change first."); return; }
    if (changes.length >= 6) { setProblem("A scenario holds at most six changes."); return; }
    onChange(JSON.stringify([...changes, next])); setDraft({}); setProblem("");
  }
  return <div id={id} tabIndex={-1} className="space-y-3 rounded-xl border border-slate-200 p-3">
    {changes.length ? <ol className="space-y-1 text-sm">{changes.map((change, index) => <li key={index} className="flex flex-wrap items-center justify-between gap-2"><span>{index + 1}. {describe(change)}</span>
      <Button type="button" variant="secondary" disabled={disabled} onClick={() => onChange(JSON.stringify(changes.filter((_, position) => position !== index)))}>Remove</Button></li>)}</ol> : <p className="text-sm text-slate-600">No hypothetical change added yet.</p>}
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="space-y-1"><span className="form-label">Kind of change</span><select className="form-input" value={kind} disabled={disabled} onChange={event => { setKind(event.target.value as ScenarioChange["type"]); setDraft({}); setProblem(""); }}>
        {Object.entries(SCENARIO_KINDS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      {kind === "billet_shortage" ? <label className="space-y-1"><span className="form-label">Billet alloy</span><input className="form-input" maxLength={40} value={draft.alloy ?? ""} disabled={disabled} onChange={event => set("alloy", event.target.value)} /></label>
        : !["delayed_receipt", "die_failure", "due_date_change"].includes(kind) ? <div className="space-y-1"><span className="form-label">Press</span><CommercialLookup field={{ label: "Press" }} kind="machines" value={draft.machine_id ?? ""} disabled={disabled} inputId={`${id}-machine`} onChange={next => set("machine_id", next)} /></div>
        : <div className="space-y-1"><span className="form-label">{kind === "die_failure" ? "Production job whose die fails" : "Production job"}</span><CommercialLookup field={{ label: "Production job" }} kind="jobs" value={draft.job_id ?? ""} disabled={disabled} inputId={`${id}-job`} onChange={next => set("job_id", next)} /></div>}
      {kind === "machine_down" || kind === "die_failure" || kind === "billet_shortage" ? <><label className="space-y-1"><span className="form-label">{kind === "machine_down" ? "First day down" : "First day unavailable"}</span><input className="form-input" type="date" value={draft.from_date ?? ""} disabled={disabled} onChange={event => set("from_date", event.target.value)} /></label>
        <label className="space-y-1"><span className="form-label">{kind === "machine_down" ? "Days down" : "Days unavailable"}</span><input className="form-input" type="number" step="1" min={1} max={14} value={draft.days ?? ""} disabled={disabled} onChange={event => set("days", event.target.value)} /></label></> : null}
      {kind === "extra_shift" ? <><label className="space-y-1"><span className="form-label">Day of the extra shift</span><input className="form-input" type="date" value={draft.date ?? ""} disabled={disabled} onChange={event => set("date", event.target.value)} /></label>
        <label className="space-y-1"><span className="form-label">Extra capacity (kg)</span><input className="form-input" type="number" step="0.001" min={0.001} value={draft.kg ?? ""} disabled={disabled} onChange={event => set("kg", event.target.value)} /></label></> : null}
      {kind === "due_date_change" ? <label className="space-y-1"><span className="form-label">New delivery date</span><input className="form-input" type="date" value={draft.due_date ?? ""} disabled={disabled} onChange={event => set("due_date", event.target.value)} /></label> : null}
      {kind === "urgent_order" ? <><label className="space-y-1"><span className="form-label">Quantity (kg)</span><input className="form-input" type="number" step="0.001" min={0.001} value={draft.kg ?? ""} disabled={disabled} onChange={event => set("kg", event.target.value)} /></label>
        <label className="space-y-1"><span className="form-label">Due date</span><input className="form-input" type="date" value={draft.due_date ?? ""} disabled={disabled} onChange={event => set("due_date", event.target.value)} /></label></> : null}
      {kind === "delayed_receipt" ? <label className="space-y-1"><span className="form-label">Delay (days)</span><input className="form-input" type="number" step="1" min={1} max={14} value={draft.days ?? ""} disabled={disabled} onChange={event => set("days", event.target.value)} /></label> : null}
    </div>
    {problem ? <p role="alert" className="text-sm font-semibold text-red-800">{problem}</p> : null}
    <Button type="button" variant="secondary" disabled={disabled || changes.length >= 6} onClick={add}>Add this change</Button>
  </div>;
}

export function CommercialMutationForm({ action, role, fixed = {}, initial = {}, title }: { action: CommercialAction; role: string; fixed?: Record<string, unknown>; initial?: Record<string, string>; title?: string }) {
  const descriptor = COMMERCIAL_ACTION_FORMS[action];
  const id = useId();
  const { locked, review } = useCommercialAction();
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [error, setError] = useState("");
  const [errorField, setErrorField] = useState<string | null>(null);
  if (!canUseCommercialAction(role, action)) return null;
  const noteless = NOTELESS_ACTIONS.includes(action);
  const fields = [...descriptor.fields.filter(field => !(field.key in fixed)), ...(noteless ? [] : [{ key: "note", label: "Reason or supporting evidence", type: "note" as const, max: 500 }])];
  const shown = fields.filter(field => commercialFieldVisible(field, values, fixed));
  function update(field: string, value: string) { setValues(current => ({ ...current, [field]: value })); setError(""); setErrorField(null); }
  async function submit() {
    const parsed = buildCommercialMutation(action, fields, values, fixed);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]; const key = String(issue?.path[0] ?? "note");
      setError(issue?.message ?? "Review these details."); setErrorField(key);
      document.getElementById(`${id}-${key}`)?.focus(); return;
    }
    await review(parsed.data as CommercialMutation);
  }
  const invalid = (key: string) => ({ "aria-invalid": errorField === key || undefined, "aria-describedby": errorField === key ? `${id}-error` : undefined });
  return <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <h3 className="font-bold text-slate-900">{title ?? descriptor.title}</h3>
    <fieldset disabled={locked} className="grid min-w-0 gap-4 sm:grid-cols-2">
      {shown.map(field => {
        const options = field.options;
        const current = values[field.key] ?? "";
        const wide = field.type === "note" || field.type === "brackets" || field.type === "changes" || field.type === "codes";
        return <div key={field.key} className={`min-w-0 space-y-1 ${wide ? "sm:col-span-2" : ""}`}>
          <label htmlFor={`${id}-${field.key}`} className="form-label">{field.label}</label>
          {field.lookup ? <CommercialLookup field={field} kind={field.lookup} parent={field.parentKey ? String(fixed[field.parentKey] ?? values[field.parentKey] ?? "") || undefined : undefined} value={current} disabled={locked} inputId={`${id}-${field.key}`} onChange={value => update(field.key, value)} />
            : field.type === "changes" ? <ChangesBuilder id={`${id}-${field.key}`} value={current} disabled={locked} onChange={value => update(field.key, value)} />
            : field.type === "bool" && options ? <select id={`${id}-${field.key}`} className="form-input" value={current} required {...invalid(field.key)} onChange={event => update(field.key, event.target.value)}><option value="" disabled>Choose</option>
                {Object.entries(options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            : options ? <select id={`${id}-${field.key}`} className="form-input" value={current} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)}>
                <option value="" disabled={!field.optional}>{field.optional ? "Not applicable" : "Choose"}</option>{Object.entries(options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            : field.type === "note" || field.type === "brackets" ? <textarea id={`${id}-${field.key}`} className="form-input min-h-24 font-mono" value={current} maxLength={field.max ?? 1000} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)} />
            : <input id={`${id}-${field.key}`} className="form-input" type={field.type === "date" ? "date" : field.type === "number" ? "number" : "text"}
                inputMode={field.type === "number" ? "decimal" : undefined} step={field.step} min={field.min} max={field.type === "number" ? field.max : undefined}
                maxLength={["number", "date"].includes(field.type ?? "") ? undefined : field.max ?? 160} value={current} required={!field.optional} {...invalid(field.key)} onChange={event => update(field.key, event.target.value)} />}
          {field.help ? <p className="text-xs text-slate-600">{field.help}</p> : null}
        </div>;
      })}
    </fieldset>
    {error ? <p id={`${id}-error`} role="alert" className="text-sm font-semibold text-red-800">{error}</p> : null}
    <p className="text-xs text-slate-500">Review the server-generated consequence before confirming. Only a confirmed database result completes the action.</p>
    <Button type="submit" disabled={locked}>Review this action</Button>
  </form>;
}
