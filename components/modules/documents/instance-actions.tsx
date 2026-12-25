"use client";
import { useState } from "react";
import { AttachmentDropZone } from "@/components/ui/attachment-drop-zone";
import { getSignedFileUrl, uploadTenantFile } from "@/lib/utils/files";
import { SHIFTS } from "@/lib/documents/presentation";
import type { Named, TypeRow } from "@/lib/documents/views";
import { RecordPicker } from "./generate-form";
import { Feedback, input, quiet, solid, useDocument } from "./controls";

export function Decision({ id, step, blocked }: { id: string; step: "verify" | "approve"; blocked: string | null }) {
  const { pending, error, done, run } = useDocument(), [note, setNote] = useState(""), [problem, setProblem] = useState<string | null>(null);
  const decide = (decision: "accepted" | "returned" | "rejected") => { if (decision !== "accepted" && note.trim().length < 3) { setProblem("Write what is wrong first."); return; } setProblem(null); run(step, { id, decision, ...(note.trim() ? { note: note.trim() } : {}) }, () => "Recorded."); };
  if (blocked) return <p className="text-sm text-neutral-700">{blocked}</p>;
  return <div className="space-y-2"><label className="block text-sm font-semibold">Note (needed to return or reject)<textarea value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={500} className={`${input} mt-1 py-2`} /></label><Feedback error={problem ?? error} done={done} />
    <div className="flex flex-wrap gap-2"><button type="button" disabled={pending} className={solid} onClick={() => decide("accepted")}>{step === "verify" ? "Verify" : "Approve"}</button><button type="button" disabled={pending} className={quiet} onClick={() => decide("returned")}>Return for correction</button><button type="button" disabled={pending} className={quiet} onClick={() => decide("rejected")}>Reject</button></div></div>;
}

const EXT: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
export function Scans({ id, companyId, items, open }: { id: string; companyId: string; items: { id: string; path: string; name: string; by: string; at: string }[]; open: boolean }) {
  const { pending, error, done, run, setError } = useDocument(), [busy, setBusy] = useState(false);
  const add = async (file: File) => { const ext = EXT[file.type]; if (!ext || file.size > 10485760) { setError("Choose a PDF, JPG, PNG or WebP file of 10 MB or less."); return; } setBusy(true); const path = `${companyId}/${id}/${crypto.randomUUID()}.${ext}`; try { await uploadTenantFile("document-scans", path, file); run("attach", { id, path, file_name: file.name.slice(0, 160), mime_type: file.type, size_bytes: file.size }, () => "Scan attached."); } catch { setError("The scan was not uploaded. Check the connection and try again."); } finally { setBusy(false); } };
  const view = async (path: string) => { const tab = window.open("", "_blank"); try { const url = await getSignedFileUrl("document-scans", path, 300); if (tab && url) { tab.opener = null; tab.location.href = url; } else throw new Error(); } catch { tab?.close(); setError("The scan could not be opened."); } };
  return <div className="space-y-3">{items.length ? <ul className="divide-y rounded-xl border border-neutral-200 text-sm">{items.map(a => <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1"><span>{a.name}<span className="block text-xs text-neutral-600">{a.by}, {a.at}</span></span><button type="button" className="min-h-11 px-2 font-semibold underline" onClick={() => void view(a.path)}>Open</button></li>)}</ul> : <p className="text-sm text-neutral-700">No scan of the paper copy yet.</p>}
    {open ? <AttachmentDropZone label="Add a scan or photo of the signed paper" hint="PDF, JPG, PNG or WebP, up to 10 MB. Values are not read from the picture. Type them in." accept="application/pdf,image/jpeg,image/png,image/webp" busy={busy || pending} onFile={add} /> : null}<Feedback error={error} done={done} /></div>;
}

export function PrintBox({ id, printers, copies, again }: { id: string; printers: { id: string; name: string; paper: string }[]; copies: number; again: boolean }) {
  const { pending, error, done, run } = useDocument();
  if (!printers.length) return <p className="text-sm text-neutral-700">No printer is set up for this department. An administrator can add one under Configuration. The PDF above can still be opened and printed.</p>;
  return <form className="grid gap-3 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget), reason = String(f.get("reason") ?? "").trim(); run("print", { id, destination_id: f.get("destination"), copies: Number(f.get("copies")), ...(reason ? { reason } : {}) }, () => "Added to the print queue."); }}>
    <label className="text-sm font-semibold">Printer<select name="destination" className={`${input} mt-1`}>{printers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label className="text-sm font-semibold">Copies<select name="copies" defaultValue={copies} className={`${input} mt-1`}>{["1 (original)", "2 (with duplicate)", "3 (with triplicate)", "4", "5"].map((l, n) => <option key={n} value={n + 1}>{l}</option>)}</select></label>
    {again ? <label className="text-sm font-semibold sm:col-span-2">Reason for printing again<input name="reason" required minLength={5} maxLength={500} className={`${input} mt-1`} /></label> : null}
    <div className="space-y-2 sm:col-span-2"><Feedback error={error} done={done} /><button disabled={pending} className={quiet}>{pending ? "Adding…" : "Add to print queue"}</button></div></form>;
}

/** A form filled on paper while the system was down is tied to its record, with the times it was really done. */
export function LinkPaper({ id, type, machines, today }: { id: string; type: TypeRow; machines: Named[]; today: string }) {
  const { pending, error, done, run } = useDocument(), [chosen, setChosen] = useState<{ id: string; label: string }[]>([]), dated = type.anchor === "period" || type.anchor === "shift", record = !dated && type.anchor !== "none";
  return <form className="grid gap-3 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget), get = (k: string) => String(f.get(k) ?? "").trim() || undefined, at = (k: string) => `${get(k)}:00+05:30`; run("link", { id, ...(record ? { anchor_id: chosen[0]?.id } : {}), ...(dated ? { from: get("from"), to: get("to") ?? get("from"), shift: get("shift"), machine_id: get("machine_id") } : {}), paper_started_at: at("started"), paper_completed_at: at("completed"), ...(get("reason") ? { reason: get("reason") } : {}) }, () => "Linked. Now type in what is on the paper."); }}>
    {record ? <div className="sm:col-span-2"><RecordPicker anchor={type.anchor} label="Record this form is for" chosen={chosen} onChange={setChosen} /></div> : null}
    {dated ? <><label className="text-sm font-semibold">From<input name="from" type="date" required max={today} className={`${input} mt-1`} /></label>{type.anchor === "period" ? <label className="text-sm font-semibold">To<input name="to" type="date" required className={`${input} mt-1`} /></label> : null}<label className="text-sm font-semibold">Shift<select name="shift" required={type.anchor === "shift"} className={`${input} mt-1`}><option value="">Choose</option>{SHIFTS.map(s => <option key={s}>{s}</option>)}</select></label>{machines.length ? <label className="text-sm font-semibold">Machine<select name="machine_id" className={`${input} mt-1`}><option value="">All machines</option>{machines.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label> : null}</> : null}
    <label className="text-sm font-semibold">Started on paper<input name="started" type="datetime-local" required className={`${input} mt-1`} /></label><label className="text-sm font-semibold">Completed on paper<input name="completed" type="datetime-local" required className={`${input} mt-1`} /></label>
    <label className="text-sm font-semibold sm:col-span-2">Reason, if another document already covers this record<input name="reason" maxLength={500} className={`${input} mt-1`} /></label><div className="space-y-2 sm:col-span-2"><Feedback error={error} done={done} /><button disabled={pending || (record && !chosen.length)} className={solid}>{pending ? "Saving…" : "Link the paper form"}</button></div></form>;
}
