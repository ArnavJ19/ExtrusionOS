"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { documentRecords } from "@/lib/actions/documents";
import { SHIFTS } from "@/lib/documents/presentation";
import type { TypeRow, Named } from "@/lib/documents/views";
import { Feedback, input, quiet, solid, useDocument } from "./controls";

type Pick = { id: string; label: string; at?: string | null };
/** Finds records of one kind by number or name. */
export function RecordPicker({ anchor, label, chosen, onChange, many = false }: { anchor: string; label: string; chosen: Pick[]; onChange: (next: Pick[]) => void; many?: boolean }) {
  const [q, setQ] = useState(""), [found, setFound] = useState<Pick[] | null>(null);
  useEffect(() => { let live = true; const t = setTimeout(() => void documentRecords(anchor, q).then(r => { if (live) setFound(r); }).catch(() => { if (live) setFound([]); }), q ? 250 : 0); return () => { live = false; clearTimeout(t); }; }, [anchor, q]);
  const has = (id: string) => chosen.some(c => c.id === id);
  return <div className="space-y-2"><label className="block text-sm font-semibold">{label}<input type="search" value={q} onChange={e => setQ(e.target.value)} maxLength={80} placeholder="Search, or choose from the latest" className={`${input} mt-1`} /></label>
    {chosen.length ? <ul className="flex flex-wrap gap-2">{chosen.map(c => <li key={c.id}><button type="button" onClick={() => onChange(chosen.filter(x => x.id !== c.id))} className="min-h-9 rounded-lg bg-orange/10 px-3 text-sm font-semibold text-violet-900" aria-label={`Remove ${c.label}`}>{c.label} ×</button></li>)}</ul> : null}
    <ul className="max-h-56 divide-y overflow-y-auto rounded-xl border border-neutral-200" aria-label={`${label} results`}>{found === null ? <li className="p-3 text-sm">Loading…</li> : !found.length ? <li className="p-3 text-sm text-neutral-700">Nothing found.</li> : found.map(r => <li key={r.id}><button type="button" aria-pressed={has(r.id)} onClick={() => onChange(has(r.id) ? chosen.filter(x => x.id !== r.id) : many ? [...chosen, r].slice(0, 50) : [r])} className={`min-h-11 w-full px-3 text-left text-sm ${has(r.id) ? "bg-orange/10 font-bold" : "hover:bg-neutral-50"}`}>{r.label}</button></li>)}</ul></div>;
}

export function GenerateForm({ type, anchorLabel, machines, people, today, monthStart, initial }: { type: TypeRow; anchorLabel: string | null; machines: Named[]; people: Named[]; today: string; monthStart: string; initial: Pick | null }) {
  const { pending, error, run, router } = useDocument(), [chosen, setChosen] = useState<Pick[]>(initial ? [initial] : []), [duplicate, setDuplicate] = useState<{ id: string; number: string; label: string } | null>(null), [made, setMade] = useState<string[]>([]);
  const dated = type.anchor === "period" || type.anchor === "shift", record = !dated && type.anchor !== "none";
  const submit = (form: FormData, again: boolean) => {
    const get = (k: string) => String(form.get(k) ?? "").trim() || undefined, due = get("due_at");
    run("generate", { code: type.code, ...(record ? chosen.length > 1 ? { anchor_ids: chosen.map(c => c.id) } : { anchor_id: chosen[0]?.id } : {}), ...(dated ? { from: get("from"), to: type.anchor === "shift" ? get("from") : get("to"), shift: get("shift"), machine_id: get("machine_id") } : {}), ...(get("assigned_to") ? { assigned_to: get("assigned_to") } : {}), ...(due ? { due_at: new Date(due).toISOString() } : {}), ...(again ? { again: true } : {}) }, data => {
      if (data.duplicate) { setDuplicate(data as { id: string; number: string; label: string }); return; }
      const ids = (data.ids as string[] | undefined) ?? []; if (ids.length > 1) { setMade(ids); setChosen([]); return; } router.push(`/documents/generated/${data.id}`);
    });
  };
  return <form className="grid gap-4 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); const again = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "again"; submit(new FormData(e.currentTarget), again); }}>
    {record ? <div className="sm:col-span-2"><RecordPicker anchor={type.anchor} label={anchorLabel ?? "Record"} chosen={chosen} onChange={next => { setChosen(next); setDuplicate(null); }} many /></div> : null}
    {dated ? <><label className="text-sm font-semibold">{type.anchor === "shift" ? "Date" : "From"}<input name="from" type="date" required defaultValue={type.anchor === "shift" ? today : monthStart} max={today} className={`${input} mt-1`} /></label>
      {type.anchor === "period" ? <label className="text-sm font-semibold">To<input name="to" type="date" required defaultValue={today} className={`${input} mt-1`} /></label> : null}
      <label className="text-sm font-semibold">Shift{type.anchor === "shift" ? "" : " (optional)"}<select name="shift" required={type.anchor === "shift"} className={`${input} mt-1`} defaultValue=""><option value="">{type.anchor === "shift" ? "Choose" : "All shifts"}</option>{SHIFTS.map(s => <option key={s}>{s}</option>)}</select></label>
      <label className="text-sm font-semibold">Machine (optional)<select name="machine_id" className={`${input} mt-1`} defaultValue=""><option value="">All machines</option>{machines.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label></> : null}
    {type.route !== "none" ? <><label className="text-sm font-semibold">Give it to (optional)<select name="assigned_to" className={`${input} mt-1`} defaultValue=""><option value="">Anyone in the department</option>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label className="text-sm font-semibold">Complete by (optional)<input name="due_at" type="datetime-local" className={`${input} mt-1`} /></label></> : null}
    <div className="space-y-2 sm:col-span-2"><Feedback error={error} />
      {duplicate ? <div role="status" className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><p><strong>{duplicate.number}</strong> already covers {duplicate.label ?? "this"}.</p><div className="flex flex-wrap gap-2"><Link href={`/documents/generated/${duplicate.id}`} className={solid}>Open {duplicate.number}</Link><button value="again" disabled={pending} className={quiet}>Create another</button></div></div>
        : <button disabled={pending || (record && !chosen.length)} className={solid}>{pending ? "Creating…" : chosen.length > 1 ? `Create ${chosen.length} documents` : "Create document"}</button>}
      {made.length ? <p role="status" className="text-sm font-semibold text-emerald-900">{made.length} documents created. <a className="underline" target="_blank" rel="noreferrer" href={`/api/pdf/documents?id=${made.join(",")}`}>Open them as one PDF</a></p> : null}</div>
  </form>;
}
