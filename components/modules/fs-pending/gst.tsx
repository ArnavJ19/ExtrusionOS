"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { GST_FIGURES, type GstFigure, type GstReview, type SubmissionStatus } from "@/lib/fs-pending/commands";
import { formatCurrency, formatDate } from "@/lib/utils/format";
import { Empty, Failure, Field, Loading, Message, Pager, Pill, Section, buttonClass, formValues, inputClass, secondaryClass, usePendingRead, usePendingWrite, when } from "./client";

const STATUS: Record<SubmissionStatus, { label: string; tone: string }> = {
  queued: { label: "Waiting to send", tone: "proposed" }, sending: { label: "Sending", tone: "proposed" }, accepted: { label: "Accepted", tone: "approved" }, tested: { label: "Test only", tone: "cleared" },
  needs_attention: { label: "Needs attention", tone: "rejected" }, withdrawn: { label: "Withdrawn", tone: "cancelled" },
};

export function GstAutomation({ providerMode }: { providerMode: "production" | "sandbox" | null }) {
  const { data, error, loading, reload } = usePendingRead("gst_compliance_command", "settings", {});
  const { note, busy, save } = usePendingWrite(reload);
  const [editing, setEditing] = useState(false);
  if (loading && !data) return <Loading what="settings" />;
  if (!data) return <Failure text={error ?? "The settings could not be read."} />;
  const state = (on: boolean) => <Pill value={on ? "approved" : "cleared"} label={on ? "Automatic" : "By hand"} />;
  return <Section title="Automatic submission" actions={data.can_change && !editing ? <button type="button" className={secondaryClass} onClick={() => setEditing(true)}>Change</button> : null}>
    {providerMode === null ? <Failure text="No GST provider is connected, so documents wait here until one is set up." /> : providerMode === "sandbox" ? <Failure text="The GST provider is in test mode. Documents are checked but not filed." /> : null}
    <Message value={note} />
    {editing ? <form className="space-y-3" onSubmit={event => {
      const values = formValues(event);
      save("gst_compliance_command", "save_settings", { einvoice_auto: values.einvoice === "on", eway_auto: values.eway === "on", reason: values.reason }, "Saved.");
      setEditing(false);
    }}>
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="einvoice" className="h-5 w-5" defaultChecked={data.einvoice_auto} disabled={!data.einvoice_applies} /><span>Submit the e-invoice when an invoice is issued{data.einvoice_applies ? "" : ". Accounts must first confirm that e-invoicing applies"}</span></label>
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="eway" className="h-5 w-5" defaultChecked={data.eway_auto} /><span>Generate the e-way bill when a vehicle is released, above {formatCurrency(data.eway_threshold)}</span></label>
      <Field label="Reason"><input className={inputClass} name="reason" required minLength={10} maxLength={500} /></Field>
      <div className="flex gap-2"><button className={buttonClass} disabled={busy}>Save</button><button type="button" className={secondaryClass} onClick={() => setEditing(false)}>Cancel</button></div>
    </form> : <dl className="grid gap-3 sm:grid-cols-2"><div><dt className="text-sm text-neutral-600">E-invoice, when an invoice is issued</dt><dd>{state(data.einvoice_auto)}</dd></div>
      <div><dt className="text-sm text-neutral-600">E-way bill, when a vehicle is released</dt><dd>{state(data.eway_auto)}</dd></div>
      {data.updated_at ? <div className="text-sm text-neutral-600 sm:col-span-2">Changed by {data.updated_by ?? "the owner"}, {when(data.updated_at)}. {data.reason}</div> : null}</dl>}
  </Section>;
}

export function GstQueue() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<SubmissionStatus | "">("");
  const { data, error, loading, reload } = usePendingRead("gst_compliance_command", "queue", { page, ...(status ? { status } : {}) });
  const { note, busy, save } = usePendingWrite(reload);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  return <Section title="Submissions" description="A document that could not be sent is tried again for about four hours, then waits for a person.">
    <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by status">{(["", ...Object.keys(STATUS)] as (SubmissionStatus | "")[]).map(value => <button key={value || "all"} type="button" aria-pressed={status === value} onClick={() => { setStatus(value); setPage(1); }}
      className={`min-h-11 rounded-full border px-3 text-sm font-bold ${status === value ? "border-neutral-950 bg-neutral-950 text-white" : "bg-white"}`}>{value ? STATUS[value].label : "All"}{value && data?.counts[value] ? ` (${data.counts[value]})` : ""}</button>)}</div>
    <Message value={note} />
    {loading && !data ? <Loading what="submissions" /> : null}
    {error ? <Failure text={error} /> : null}
    {data && !data.rows.length ? <Empty>{status ? "Nothing has this status." : "Nothing has been submitted automatically yet."}</Empty> : null}
    {data?.rows.length ? <ul className="divide-y rounded-xl border">{data.rows.map(row => <li key={row.id} className="space-y-2 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2"><p><Link className="font-bold underline" href={`/${row.kind === "einvoice" ? "invoices" : "dispatches"}/${row.record_id}`}>{row.number ?? "Open record"}</Link> <span className="text-neutral-600">{row.kind === "einvoice" ? "E-invoice" : "E-way bill"}</span></p>
        <Pill value={STATUS[row.status].tone} label={STATUS[row.status].label} /></div>
      {row.message ? <p className={row.status === "needs_attention" ? "font-semibold text-rose-800" : ""}>{row.message}</p> : null}
      <p className="text-neutral-600">Issued by {row.requested_by ?? "staff"}, {when(row.requested_at)}. {row.finished_at ? `Finished ${when(row.finished_at)}.` : row.next_attempt_at ? `${row.attempts} ${row.attempts === 1 ? "try" : "tries"}. Next ${when(row.next_attempt_at)}.` : `${row.attempts} ${row.attempts === 1 ? "try" : "tries"}.`}</p>
      {data.can_act && ["needs_attention", "queued"].includes(row.status) ? withdrawing === row.id
        ? <form className="flex flex-wrap items-end gap-2" onSubmit={event => { save("gst_compliance_command", "withdraw", { id: row.id, reason: formValues(event).reason }, "Withdrawn. Submit it by hand."); setWithdrawing(null); }}>
          <div className="min-w-56 flex-1"><Field label="Why is it withdrawn?"><input className={inputClass} name="reason" required minLength={5} maxLength={300} /></Field></div><button className={buttonClass} disabled={busy}>Withdraw</button></form>
        : <div className="flex flex-wrap gap-2">{row.status === "needs_attention" ? <button type="button" className={buttonClass} disabled={busy} onClick={() => save("gst_compliance_command", "retry", { id: row.id }, "It will be sent again within a few minutes.")}>Send again</button> : null}
          <button type="button" className={secondaryClass} onClick={() => setWithdrawing(row.id)}>Withdraw</button></div> : null}
    </li>)}</ul> : null}
    {data ? <Pager page={data.page} total={data.total} onPage={setPage} /> : null}
  </Section>;
}

const KEYS = Object.keys(GST_FIGURES) as GstFigure[];
const isCount = (key: GstFigure) => key.endsWith("_count");
const show = (key: GstFigure, value: number) => isCount(key) ? value.toLocaleString("en-IN") : formatCurrency(value);
const differs = (a: number, b: number) => Math.abs(a - b) > 0.99;

function Comparison({ row }: { row: GstReview }) {
  return <div className="overflow-x-auto"><table className="industrial-table"><thead><tr><th>Figure</th><th>Register</th><th>Filed</th><th>Difference</th></tr></thead><tbody>{KEYS.map(key => {
    const gap = differs(row.register[key], row.filed[key]);
    return <tr key={key}><td>{GST_FIGURES[key]}</td><td>{show(key, row.register[key])}</td><td>{show(key, row.filed[key])}</td><td className={gap ? "font-bold text-rose-800" : ""}>{gap ? show(key, row.filed[key] - row.register[key]) : "Agrees"}</td></tr>;
  })}</tbody></table></div>;
}

/** FS-24: the filed GSTR-1 against the outward register, prepared by one person and agreed by another. */
export function GstReturn({ month, today }: { month: string; today: string }) {
  const router = useRouter();
  const { data, error, loading, reload } = usePendingRead("gst_compliance_command", "month", { month });
  const { note, busy, save, requestId } = usePendingWrite(reload);
  const [returning, setReturning] = useState(false);
  const [filed, setFiled] = useState<Partial<Record<GstFigure, string>>>({});
  const current = data?.reviews.find(row => row.status === "prepared" || row.status === "agreed");
  const different = data ? KEYS.some(key => filed[key]?.trim() && differs(Number(filed[key]), data.register[key])) : false;
  return <div className="space-y-4">
    <Section title="Month"><Field label="Return for"><input className={inputClass} type="month" value={month.slice(0, 7)} max={today.slice(0, 7)} onChange={event => event.target.value && router.replace(`/invoices/gst-returns?month=${event.target.value}`)} /></Field></Section>
    {loading && !data ? <Loading what="the month" /> : null}
    {error ? <Failure text={error} /> : null}
    {data?.without_irn.length ? <Section title={`${data.without_irn.length} invoice(s) without an e-invoice number`} description="A registered buyer cannot claim credit on these until they are submitted.">
      <ul className="flex flex-wrap gap-x-4 gap-y-2 text-sm">{data.without_irn.map(row => <li key={row.id}><Link className="font-bold underline" href={`/invoices/${row.id}`}>{row.number}</Link> {formatDate(row.date)}, {formatCurrency(row.total)}</li>)}</ul></Section> : null}
    <Message value={note} />
    {current ? <Section title={`Return ${current.acknowledgement}`} description={`Filed ${formatDate(current.filed_on)}. Prepared by ${current.prepared_by ?? "staff"}, ${when(current.prepared_at)}.`} actions={<Pill value={current.status === "agreed" ? "approved" : "proposed"} label={current.status === "agreed" ? "Agreed" : "Waiting for a second person"} />}>
      {current.register_changed ? <Failure text="The register has changed since this was prepared. Prepare it again with the current figures." /> : null}
      <Comparison row={current} />
      {current.explanation ? <p className="text-sm"><span className="font-bold">Explanation:</span> {current.explanation}</p> : null}
      {current.status === "agreed" ? <p className="text-sm text-neutral-600">Agreed by {current.decided_by ?? "staff"}, {when(current.decided_at)}.{current.note ? ` ${current.note}` : ""}</p>
        : current.mine ? <p className="text-sm text-neutral-600">Someone else in accounts agrees this return.</p>
          : returning ? <form className="flex flex-wrap items-end gap-2" onSubmit={event => { save("gst_compliance_command", "decide_review", { id: current.id, decision: "returned", note: formValues(event).note }, "Returned for correction."); setReturning(false); }}>
            <div className="min-w-56 flex-1"><Field label="What needs correcting?"><input className={inputClass} name="note" required minLength={3} maxLength={500} /></Field></div><button className={buttonClass} disabled={busy}>Return it</button></form>
            : <div className="flex flex-wrap gap-2"><button type="button" className={buttonClass} disabled={busy || current.register_changed} onClick={() => save("gst_compliance_command", "decide_review", { id: current.id, decision: "agreed" }, "Return agreed.")}>Agree return</button><button type="button" className={secondaryClass} onClick={() => setReturning(true)}>Return for correction</button></div>}
    </Section> : null}
    {data && (!current || current.register_changed) ? <Section title="Enter the filed return" description="Copy each figure from the filed GSTR-1. Differences of less than one rupee are ignored."><form className="space-y-4" onSubmit={event => {
      const values = formValues(event);
      save("gst_compliance_command", "prepare_review", { request_id: requestId, month, acknowledgement: values.acknowledgement, filed_on: values.filed_on, filed: Object.fromEntries(KEYS.map(key => [key, Number(values[key])])) as Record<GstFigure, number>,
        ...(values.explanation ? { explanation: values.explanation } : {}) }, "Prepared. A second person now agrees it.");
    }}>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{KEYS.map(key => <Field key={key} label={GST_FIGURES[key]} hint={`Register: ${show(key, data.register[key])}`}>
        <input className={inputClass} name={key} type="number" inputMode="decimal" min="0" step={isCount(key) ? "1" : "0.01"} required value={filed[key] ?? ""} onChange={event => setFiled(old => ({ ...old, [key]: event.target.value }))} /></Field>)}</div>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Acknowledgement number (ARN)"><input className={inputClass} name="acknowledgement" required minLength={5} maxLength={60} /></Field><Field label="Filed on"><input className={inputClass} name="filed_on" type="date" min={month} max={today} required /></Field></div>
      {different ? <Field label="Explain the difference"><textarea className={`${inputClass} py-2`} name="explanation" rows={3} required minLength={10} maxLength={1000} /></Field> : null}
      <button className={buttonClass} disabled={busy}>Send to a second person</button></form></Section> : null}
    {data && data.reviews.some(row => row.status === "returned" || row.status === "replaced") ? <Section title="Earlier versions"><ul className="divide-y rounded-xl border text-sm">{data.reviews.filter(row => row.status === "returned" || row.status === "replaced").map(row =>
      <li key={row.id} className="p-3">Version {row.version}, {row.acknowledgement}: {row.status === "returned" ? `returned by ${row.decided_by ?? "staff"}` : "replaced"}{row.note ? `. ${row.note}` : ""}</li>)}</ul></Section> : null}
  </div>;
}
