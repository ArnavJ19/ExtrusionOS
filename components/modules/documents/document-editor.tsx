"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { changedEntries, draftKey, startingDraft, type Draft } from "@/lib/documents/edit";
import type { DocField, DocSpec, TableBlock } from "@/lib/documents/types";
import { HIDDEN, fieldValue, formatValue, indexEntries, tableRows, type DocContent, type DocEntry, type TableRow } from "@/lib/documents/values";
import type { Missing } from "@/lib/documents/views";
import { sectionCard } from "./document-body";
import { Feedback, input, quiet, solid, useDocument } from "./controls";

function Entry({ field, value, onChange, label, missing }: { field: DocField; value: string; onChange: (v: string) => void; label: string; missing: boolean }) {
  const common = { value, "aria-label": label, "aria-invalid": missing || undefined, className: `${input} ${missing ? "border-amber-500 bg-amber-50" : ""}` };
  if (field.type === "note") return <textarea {...common} rows={3} maxLength={4000} onChange={e => onChange(e.target.value)} className={`${common.className} py-2`} />;
  if (field.type === "yn") return <select {...common} onChange={e => onChange(e.target.value)}><option value="">Choose</option><option value="true">Yes</option><option value="false">No</option></select>;
  if (field.type === "pick") return <select {...common} onChange={e => onChange(e.target.value)}><option value="">Choose</option>{(field.opts ?? []).map(o => <option key={o}>{o}</option>)}</select>;
  const numeric = ["num", "int", "money"].includes(field.type);
  return <input {...common} type={field.type === "date" ? "date" : field.type === "datetime" ? "datetime-local" : field.type === "time" ? "time" : "text"} inputMode={numeric ? "decimal" : undefined} pattern={numeric ? "-?[0-9]*\\.?[0-9]*" : undefined} maxLength={numeric ? 20 : 500} onChange={e => onChange(e.target.value)} />;
}

/** Recording values from the floor. Values that belong to an ERP record are shown and cannot be typed over. */
export function DocumentEditor({ id, version, spec, content, entries, missing, returned }: { id: string; version: number; spec: DocSpec; content: DocContent; entries: DocEntry[]; missing: Missing[]; returned: boolean }) {
  const start = useMemo(() => startingDraft(spec, entries), [spec, entries]), [draft, setDraft] = useState<Draft>(start), { pending, error, done, run } = useDocument(), [reason, setReason] = useState(""), [extra, setExtra] = useState<Record<string, number>>({});
  const base = useRef(start);
  // After a save the server's values are the new starting point; anything typed meanwhile is kept.
  useEffect(() => { const old = base.current; setDraft(d => ({ ...start, ...Object.fromEntries(Object.entries(d).filter(([k, v]) => (old[k] ?? "") !== v && (start[k] ?? "") !== v)) })); base.current = start; }, [start]);
  const changes = changedEntries(spec, start, draft), dirty = changes.length > 0, index = useMemo(() => indexEntries(entries), [entries]);
  useEffect(() => { if (!dirty) return; const warn = (e: BeforeUnloadEvent) => e.preventDefault(); window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn); }, [dirty]);
  const set = (k: string) => (v: string) => setDraft(d => ({ ...d, [k]: v })), lacks = (b: string, f: string, r = "") => missing.some(m => m.block === b && m.field === f && (m.row ?? "") === r) && !(draft[draftKey(b, r, f)] ?? "");
  const save = (submit: boolean) => { const send = () => run("submit", { id }, () => "Submitted. A second person verifies it next."); if (!dirty) { if (submit) send(); return; } run("save", { id, row_version: version, entries: changes, ...(reason.trim() ? { reason: reason.trim() } : {}) }, () => { if (submit) { send(); return; } return "Saved."; }); };
  const lines = (b: TableBlock): TableRow[] => { const saved = tableRows(b, content, entries); if (b.cols.length || !b.extra.length) return saved; const used = saved.reduce((n, r) => Math.max(n, Number(r.key.replace(/\D/g, "")) || 0), 0), add = Math.max(extra[b.k] ?? 0, saved.length ? 0 : 3); return [...saved, ...Array.from({ length: add }, (_, n) => ({ key: `n${used + n + 1}`, source: {}, recorded: {} }))]; };
  const editsOld = changes.some(c => start[draftKey(c.b, c.r, c.f)]);
  return <form className="space-y-4" onSubmit={e => { e.preventDefault(); save(false); }}>{spec.blocks.map(b => {
    if (b.t === "note") return <p key={b.k} className="rounded-xl border border-neutral-300 bg-neutral-50 p-3 text-sm font-semibold">{b.text}</p>;
    const head = <h3 className="border-b border-neutral-200 bg-neutral-50 px-4 py-2 text-sm font-bold">{b.title}</h3>;
    if (b.t === "fields") return <section key={b.k} className={sectionCard}>{head}<div className="grid gap-x-6 gap-y-3 p-4 text-sm sm:grid-cols-2 xl:grid-cols-3">{b.fields.map(f => {
      const name = `${f.label}${f.unit ? ` (${f.unit})` : ""}`;
      if (f.src) { const { value, hidden } = fieldValue(b.k, f, content, index), text = formatValue(f.type, value); return <div key={f.k}><p className="text-xs text-neutral-600">{name}</p><p className={`font-semibold [overflow-wrap:anywhere] ${!text && !hidden && f.req ? "text-amber-900" : ""}`}>{hidden ? HIDDEN : text || (f.req ? "Missing from the source record" : "Not recorded")}</p></div>; }
      const k = draftKey(b.k, "", f.k); return <div key={f.k} className={f.type === "note" ? "sm:col-span-2 xl:col-span-3" : ""}><p className="mb-1 text-xs font-semibold text-neutral-700" aria-hidden="true">{name}{f.req ? " *" : ""}</p><Entry field={f} label={`${name}${f.req ? ", required" : ""}`} value={draft[k] ?? ""} onChange={set(k)} missing={lacks(b.k, f.k)} /></div>; })}</div></section>;
    if (b.t === "check") return <section key={b.k} className={sectionCard}>{head}<ul className="divide-y divide-neutral-100 text-sm">{b.items.map(item => { const k = draftKey(b.k, "", item.k); return <li key={item.k}><fieldset className={`flex flex-wrap items-center justify-between gap-x-4 px-4 py-1 ${lacks(b.k, item.k) ? "bg-amber-50" : ""}`}><legend className="float-left min-w-0 flex-1 py-2">{item.label}</legend><div className="flex">{(["yes", "no", "na"] as const).map(v => <label key={v} className="inline-flex min-h-11 items-center gap-1.5 px-2 font-semibold"><input type="radio" name={k} checked={draft[k] === v} onChange={() => set(k)(v)} className="h-5 w-5 accent-neutral-900" />{{ yes: "Yes", no: "No", na: "N/A" }[v]}</label>)}</div></fieldset></li>; })}</ul></section>;
    const rows = lines(b), typed = !b.cols.length && b.extra.length > 0;
    return <section key={b.k} className={sectionCard}>{head}{!rows.length ? <p className="p-4 text-sm text-neutral-700">{missing.some(m => m.block === b.k && !m.field && !m.row) ? "No records in the ERP yet. This section needs at least one before the document can be submitted." : "No records in the ERP yet."}</p> : <div className="max-h-[40rem] overflow-auto"><table className="w-full text-sm"><thead><tr>{b.cols.map(c => <th key={c.c} scope="col" className="whitespace-nowrap px-3 py-2 text-left">{c.label}</th>)}{b.extra.map(x => <th key={x.k} scope="col" className="whitespace-nowrap px-3 py-2 text-left">{x.label}{x.unit ? ` (${x.unit})` : ""}{x.req ? " *" : ""}</th>)}</tr></thead>
      <tbody className="divide-y divide-neutral-100">{rows.map((r, n) => <tr key={r.key}>{b.cols.map(c => <td key={c.c} className="px-3 py-2">{formatValue(c.type, r.source[c.c])}</td>)}{b.extra.map(x => { const k = draftKey(b.k, r.key, x.k); return <td key={x.k} className="min-w-[8rem] px-2 py-1.5"><Entry field={x} label={`${x.label}, line ${n + 1}`} value={draft[k] ?? ""} onChange={set(k)} missing={lacks(b.k, x.k, r.key)} /></td>; })}</tr>)}</tbody></table></div>}
      {typed ? <div className="border-t border-neutral-100 p-3"><button type="button" className={quiet} onClick={() => setExtra(x => ({ ...x, [b.k]: Math.max(x[b.k] ?? 0, tableRows(b, content, entries).length ? 0 : 3) + 1 }))}>Add a line</button></div> : null}</section>; })}
    <div className="sticky bottom-20 z-10 space-y-2 rounded-2xl border border-neutral-300 bg-white p-3 shadow-lg lg:bottom-3">
      {editsOld ? <label className="block text-sm font-semibold">Reason for changing a saved value{returned ? "" : " (optional)"}<input value={reason} onChange={e => setReason(e.target.value)} maxLength={500} required={returned} className={`${input} mt-1`} /></label> : null}
      <Feedback error={error} done={done} /><div className="flex flex-wrap items-center gap-2"><button disabled={pending || !dirty} className={quiet}>{pending ? "Saving…" : "Save"}</button><button type="button" disabled={pending} onClick={() => save(true)} className={solid}>{dirty ? "Save and submit" : "Submit for verification"}</button><p className="text-sm text-neutral-700">{dirty ? `${changes.length} not saved yet` : missing.length ? `${missing.length} required ${missing.length === 1 ? "item" : "items"} missing` : "Every required item is recorded"}</p></div></div>
  </form>;
}
