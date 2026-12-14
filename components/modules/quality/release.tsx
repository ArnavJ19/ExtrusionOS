"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { qualityReleaseAction } from "@/lib/actions/quality-release";
import { roundHalfUp } from "@/lib/calculations/pcda/rounding";
import { traceHref, traceLabels } from "@/lib/quality/workstream";
import {
  DOCUMENT_KINDS, DOCUMENT_LABEL, HOLD_LABEL, RESTRICTION_KINDS, RESTRICTION_LABEL, RESTRICTION_SUBJECTS, decisionSummary, firstPassView, pareto,
  type QualityAnalytics, type ReleaseDecision, restrictionFits,
} from "@/lib/quality/release";
import type { z } from "zod";
import type { concessionListSchema, descendantsSchema, documentPageSchema, restrictionPageSchema } from "@/lib/quality/release";

const box = "rounded-3xl border border-slate-200 bg-white p-5";
const field = "form-input";
const when = (v: string | null) => v ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—";
const kindLabel = (k: string) => traceLabels[k] ?? (k === "drawing_revision" ? "Drawing revision" : k.replace(/_/g, " "));

function useCommand() {
  const router = useRouter(); const [busy, start] = useTransition(); const [message, setMessage] = useState("");
  const run = (input: Record<string, unknown>, done: string) => start(async () => {
    const r = await qualityReleaseAction(input);
    setMessage(r.success ? done : r.error);
    if (r.success) router.refresh();
  });
  return { busy, message, run };
}

/** §24 the authoritative decision for one record: holds, waived restrictions and advisories, each with its source. */
export function DecisionView({ decision }: { decision: ReleaseDecision }) {
  const row = (h: ReleaseDecision["holds"][number], i: number) => <li key={`${h.code}:${h.id}:${i}`} className="border-t py-2 first:border-t-0">
    <p className="font-semibold">{HOLD_LABEL[h.code] ?? h.code}</p>
    <p className="text-sm text-slate-700">{h.reason}</p>
    <p className="text-xs text-slate-500">On <a className="underline" href={traceHref(h.id, h.kind)}>{kindLabel(h.kind)}</a></p>
  </li>;
  return <section className={`${box} space-y-3`} aria-live="polite">
    <p className={`rounded-2xl p-3 text-sm font-bold ${decision.released ? "bg-emerald-50 text-emerald-900" : "bg-rose-50 text-rose-900"}`}>{decisionSummary(decision)}</p>
    {decision.holds.length ? <div><h3 className="font-bold">Holds</h3><ul>{decision.holds.map(row)}</ul></div> : null}
    {decision.concessions.length ? <div><h3 className="font-bold">Waived by concession for this customer</h3>
      <ul className="text-sm">{decision.concessions.map((c) => <li key={c.concession_id} className="border-t py-2 first:border-t-0">{c.reason}</li>)}</ul></div> : null}
    {decision.advisories.length ? <div><h3 className="font-bold">Advisories</h3>
      <p className="text-xs text-slate-500">Shown for review; no movement guard enforces these today (owner decision D-19).</p><ul>{decision.advisories.map(row)}</ul></div> : null}
    <p className="text-xs text-slate-500">Evaluated {when(decision.evaluated_at)} across {decision.lineage_records} record{decision.lineage_records === 1 ? "" : "s"} of material lineage.
      Every movement rechecks its holds; this page does not release anything.</p>
  </section>;
}

export function DescendantsView({ data }: { data: z.infer<typeof descendantsSchema> }) {
  const held = data.nodes.filter((n) => (n.hold_count ?? 0) > 0).length;
  return <section className={`${box} space-y-3`}>
    <h2 className="font-bold">What this material reached</h2>
    <p className="text-sm">{data.total} downstream record{data.total === 1 ? "" : "s"}; {held} of those listed are on hold.
      {data.customers.length ? ` Shipped to: ${data.customers.join(", ")}.` : " Nothing has been dispatched."}</p>
    {data.dispatches.length ? <ul className="text-sm">{data.dispatches.map((d) => <li key={d.id}>Dispatch {d.number} · {d.status} · {d.customer}</li>)}</ul> : null}
    <div className="overflow-x-auto"><table className="w-full min-w-[30rem] text-left text-sm"><thead><tr className="text-xs uppercase text-slate-500"><th>Record</th><th>Type</th><th>Status</th><th>Holds</th></tr></thead>
      <tbody>{data.nodes.map((n) => <tr key={`${n.kind}:${n.id}`} className="border-t"><td><a className="underline" href={traceHref(n.id, n.kind)}>{n.label ?? n.id.slice(0, 8)}</a></td>
        <td>{kindLabel(n.kind)}</td><td>{n.status ?? "—"}</td><td>{n.hold_count ?? "—"}</td></tr>)}</tbody></table></div>
    {data.total > data.nodes.length ? <p className="text-xs text-slate-500">The first {data.nodes.length} are listed.</p> : null}
  </section>;
}

export function RestrictionOpenForm({ customers, subject }: { customers: { id: string; name: string }[]; subject?: { kind: string; id: string } }) {
  const { busy, message, run } = useCommand();
  const [kind, setKind] = useState<(typeof RESTRICTION_KINDS)[number]>("material_identity");
  const subjects = RESTRICTION_SUBJECTS.filter((s) => restrictionFits(kind, s));
  return <form className={`${box} space-y-3`} action={(form) => {
    const v = (k: string) => String(form.get(k) ?? "").trim();
    run({ command: "restriction.open", restriction_kind: kind, subject_kind: v("subject_kind"), subject_id: v("subject_id"),
      ...(kind === "customer" ? { customer_id: v("customer_id") } : {}), reason: v("reason") }, "Restriction opened. Every movement of this material and what was made from it now checks it.");
  }}>
    <h2 className="font-bold">Open a restriction</h2>
    <p className="text-sm text-slate-600">A restriction stops allocation, issue, production start, packing, transfer and dispatch of the record and everything made from it. A different person lifts it.</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm"><span className="form-label">Restriction</span><select className={field} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
        {RESTRICTION_KINDS.map((k) => <option key={k} value={k}>{RESTRICTION_LABEL[k]}</option>)}</select></label>
      <label className="text-sm"><span className="form-label">Record type</span><select name="subject_kind" className={field} defaultValue={subject && subjects.includes(subject.kind as never) ? subject.kind : subjects[0]}>
        {subjects.map((s) => <option key={s} value={s}>{kindLabel(s)}</option>)}</select></label>
      <label className="text-sm sm:col-span-2"><span className="form-label">Record ID</span><input name="subject_id" className={field} defaultValue={subject?.id ?? ""} required
        placeholder="Copy the ID from the trace page or the drawing revision" /></label>
      {kind === "customer" ? <label className="text-sm sm:col-span-2"><span className="form-label">Customer</span><select name="customer_id" className={field} required>
        <option value="">Choose a customer</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label> : null}
      <label className="text-sm sm:col-span-2"><span className="form-label">Reason</span><textarea name="reason" className={field} minLength={8} maxLength={1000} required /></label>
    </div>
    <Button type="submit" disabled={busy}>{busy ? "Opening…" : "Open restriction"}</Button>
    {message ? <p role="status" className="text-sm font-semibold">{message}</p> : null}
  </form>;
}

type RestrictionRow = z.infer<typeof restrictionPageSchema>["rows"][number];
type ConcessionRow = z.infer<typeof concessionListSchema>[number];

export function RestrictionRowView({ row, concessions, customers, actorId, canManage, canRequest, canApprove }: {
  row: RestrictionRow; concessions: ConcessionRow[]; customers: { id: string; name: string }[]; actorId: string;
  canManage: boolean; canRequest: boolean; canApprove: boolean;
}) {
  const { busy, message, run } = useCommand();
  const waivable = (row.restriction_kind === "customer" || row.restriction_kind === "drawing_revision") && !row.lifted_at;
  return <article className="space-y-2 border-t py-3 first:border-t-0">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <p className="font-semibold">{RESTRICTION_LABEL[row.restriction_kind]} · {kindLabel(row.subject_kind)} {row.subject_label ?? row.subject_id.slice(0, 8)}
        {row.customer ? ` · ${row.customer}` : ""}</p>
      <p className="text-xs text-slate-500">Opened {when(row.opened_at)} by {row.opened_by ?? "—"}{row.lifted_at ? ` · lifted ${when(row.lifted_at)}` : ""}</p>
    </div>
    <p className="text-sm text-slate-700">{row.reason}</p>
    {row.lift_note ? <p className="text-sm text-slate-500">Lifted: {row.lift_note}</p> : null}
    {concessions.length ? <ul className="text-sm">{concessions.map((c) => <li key={c.id} className="flex flex-wrap items-center gap-2">
      <span>Concession for {c.customer} until {c.valid_until} · {c.state}{c.approved_by ? ` (approved by ${c.approved_by})` : ` (requested by ${c.requested_by})`}</span>
      {canApprove && c.state === "pending" && c.requested_by_id !== actorId ? <form className="flex gap-2" action={(form) => run({ command: "concession.approve", id: c.id, note: String(form.get("note") ?? "").trim() }, "Concession approved.")}>
        <input name="note" aria-label="Approval note" className={field} placeholder="Customer acceptance reference" minLength={5} required /><Button type="submit" disabled={busy}>Approve</Button></form> : null}
      {canApprove && (c.state === "active" || c.state === "pending") ? <form className="flex gap-2" action={(form) => run({ command: "concession.revoke", id: c.id, note: String(form.get("note") ?? "").trim() }, "Concession revoked.")}>
        <input name="note" aria-label="Reason for revoking" className={field} placeholder="Why it is revoked" minLength={8} required /><Button type="submit" disabled={busy} variant="secondary">Revoke</Button></form> : null}
    </li>)}</ul> : null}
    {waivable && canRequest ? <details className="text-sm"><summary className="cursor-pointer font-semibold">Request a concession</summary>
      <form className="mt-2 grid gap-2 sm:grid-cols-3" action={(form) => {
        const v = (k: string) => String(form.get(k) ?? "").trim();
        run({ command: "concession.request", restriction_id: row.id, customer_id: v("customer_id"), reason: v("reason"), valid_until: v("valid_until") },
          "Concession requested. A different person must approve it.");
      }}>
        <select name="customer_id" aria-label="Customer" className={field} required><option value="">Customer</option>
          {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <input name="valid_until" aria-label="Valid until" type="date" className={field} required />
        <input name="reason" aria-label="Reason" className={field} placeholder="Customer's written acceptance" minLength={8} required />
        <Button type="submit" disabled={busy}>Request</Button>
      </form></details> : null}
    {canManage && !row.lifted_at ? <details className="text-sm"><summary className="cursor-pointer font-semibold">Lift restriction</summary>
      <form className="mt-2 flex flex-wrap gap-2" action={(form) => run({ command: "restriction.lift", id: row.id, note: String(form.get("note") ?? "").trim() }, "Restriction lifted.")}>
        <input name="note" aria-label="Why it is lifted" className={`${field} min-w-64`} placeholder="Evidence that the restriction no longer applies" minLength={8} required />
        <Button type="submit" disabled={busy}>Lift</Button>
      </form><p className="mt-1 text-xs text-slate-500">The person who opened it cannot lift it.</p></details> : null}
    {message ? <p role="status" className="text-sm font-semibold">{message}</p> : null}
  </article>;
}

type DocumentRow = z.infer<typeof documentPageSchema>["rows"][number];
export function DocumentPrepareForm({ profiles, customers }: { profiles: { id: string; label: string }[]; customers: { id: string; name: string }[] }) {
  const { busy, message, run } = useCommand();
  return <form className={`${box} space-y-3`} action={(form) => {
    const v = (k: string) => String(form.get(k) ?? "").trim();
    run({ command: "document.prepare", document_kind: v("document_kind"), document_number: v("document_number"), revision: v("revision"), title: v("title"),
      ...(v("profile_id") ? { profile_id: v("profile_id") } : {}), ...(v("customer_id") ? { customer_id: v("customer_id") } : {}),
      customer_required: form.get("customer_required") === "on", reference: v("reference") }, "Draft registered. A different person approves it.");
  }}>
    <h2 className="font-bold">Register a document revision</h2>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className="text-sm"><span className="form-label">Type</span><select name="document_kind" className={field}>{DOCUMENT_KINDS.map((k) => <option key={k} value={k}>{DOCUMENT_LABEL[k]}</option>)}</select></label>
      <label className="text-sm"><span className="form-label">Document number</span><input name="document_number" className={field} required placeholder="CP-OM-0142" /></label>
      <label className="text-sm"><span className="form-label">Revision</span><input name="revision" className={field} required placeholder="B" /></label>
      <label className="text-sm sm:col-span-3"><span className="form-label">Title</span><input name="title" className={field} required minLength={5} /></label>
      <label className="text-sm"><span className="form-label">Profile (optional)</span><select name="profile_id" className={field}><option value="">None</option>
        {profiles.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
      <label className="text-sm"><span className="form-label">Customer (optional)</span><select name="customer_id" className={field}><option value="">None</option>
        {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="customer_required" /> Required by this customer</label>
      <label className="text-sm sm:col-span-3"><span className="form-label">Where the controlled copy is held</span><input name="reference" className={field} required minLength={5}
        placeholder="Document control register, shelf, or file location" /></label>
    </div>
    <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Register draft"}</Button>
    {message ? <p role="status" className="text-sm font-semibold">{message}</p> : null}
  </form>;
}

export function DocumentApprove({ row, actorId }: { row: DocumentRow; actorId: string }) {
  const { busy, message, run } = useCommand();
  if (row.status !== "draft" || row.prepared_by_id === actorId) return null;
  return <form className="flex flex-wrap gap-2" action={(form) => run({ command: "document.approve", id: row.id, note: String(form.get("note") ?? "").trim() },
    "Approved. Any earlier approved revision is now superseded.")}>
    <input name="note" aria-label="Review note" className={field} placeholder="What was reviewed" minLength={5} required />
    <Button type="submit" disabled={busy}>Approve</Button>
    {message ? <p role="status" className="text-sm font-semibold">{message}</p> : null}
  </form>;
}

/** §26 first-pass yield and defect Pareto with the sample-size rule; never a rate from too few jobs. */
export function AnalyticsView({ data }: { data: QualityAnalytics }) {
  const fp = firstPassView(data.first_pass);
  const scrap = pareto(data.scrap_pareto, (r) => r.kg);
  const ncr = pareto(data.ncr_by_source, (r) => r.count);
  const table = (rows: ReturnType<typeof pareto>, unit: string) => rows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[28rem] text-left text-sm">
    <thead><tr className="text-xs uppercase text-slate-500"><th>Category</th><th>{unit}</th><th>Share</th><th>Cumulative</th></tr></thead>
    <tbody>{rows.map((r) => <tr key={r.category} className={`border-t ${r.vital ? "font-semibold" : ""}`}><td>{r.category.replace(/_/g, " ")}</td>
      <td>{r.value.toLocaleString("en-IN", { maximumFractionDigits: 3 })}</td><td>{roundHalfUp(r.share, 1)}%</td><td>{roundHalfUp(r.cumulative, 1)}%</td></tr>)}</tbody></table></div>
    : <p className="text-sm text-slate-500">Nothing recorded in this period.</p>;
  return <div className="space-y-4">
    <section className={box}><h2 className="font-bold">First-pass yield</h2><p className="mt-1 text-sm">{fp.text}</p>
      <p className="mt-1 text-xs text-slate-500">A job passes first time when its first final inspection in the period was approved. Reversed inspections are left out.</p></section>
    <section className={`${box} space-y-2`}><h2 className="font-bold">Process scrap by category (kg)</h2>{table(scrap, "kg")}
      <p className="text-xs text-slate-500">Bold rows make up the first 80 % of the total. Reversed scrap postings are left out.</p></section>
    <section className={`${box} space-y-2`}><h2 className="font-bold">NCRs by source</h2>{table(ncr, "NCRs")}</section>
  </div>;
}
