"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDeferredValue, useState, type ReactNode } from "react";
import type { BorrowRow } from "@/lib/fs-pending/commands";
import { formatDate, formatWeight } from "@/lib/utils/format";
import { Empty, Failure, Field, Loading, Message, Pager, Pill, Section, buttonClass, formValues, inputClass, pendingCall, secondaryClass, usePendingRead, usePendingWrite, when } from "./client";

const STATUS: Record<BorrowRow["status"], { label: string; tone: string }> = {
  requested: { label: "Waiting for approval", tone: "proposed" }, approved: { label: "Out", tone: "held" }, replaced: { label: "Replaced", tone: "approved" },
  refused: { label: "Refused", tone: "rejected" }, cancelled: { label: "Cancelled", tone: "cancelled" },
};
const StatusPill = ({ row }: { row: Pick<BorrowRow, "status" | "overdue"> }) => <Pill value={row.overdue ? "rejected" : STATUS[row.status].tone} label={row.overdue ? "Overdue" : STATUS[row.status].label} />;

/** FS-58: every time one customer's metal was used for another job. */
export function BorrowList({ canRequest }: { canRequest: boolean }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search);
  const { data, error, loading } = usePendingRead("customer_metal_borrow_command", "list", { page, ...(status ? { status: status as BorrowRow["status"] | "overdue" } : {}), ...(query.trim() ? { search: query.trim() } : {}) });
  return <Section title="Borrowed customer metal" description="The metal stays the customer's until the same weight is put back."
    actions={canRequest ? <Link className={`${buttonClass} inline-flex items-center`} href="/inventory/customer-metal/borrows/new">Ask to borrow metal</Link> : null}>
    {data ? <dl className="grid gap-3 sm:grid-cols-3">{[["Still to put back", formatWeight(data.summary.outstanding_kg)], ["Overdue", String(data.summary.overdue)], ["Waiting for approval", String(data.summary.requested)]].map(([label, value]) =>
      <div key={label} className="rounded-xl bg-neutral-50 p-3"><dt className="text-xs font-semibold text-neutral-600">{label}</dt><dd className="text-xl font-black">{value}</dd></div>)}</dl> : null}
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Search"><input className={inputClass} value={search} maxLength={60} placeholder="Number, customer, job or receipt" onChange={event => { setSearch(event.target.value); setPage(1); }} /></Field>
      <Field label="Status"><select className={inputClass} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}><option value="">All</option><option value="overdue">Overdue</option>{Object.entries(STATUS).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}</select></Field>
    </div>
    {loading && !data ? <Loading what="borrowed metal" /> : null}
    {error ? <Failure text={error} /> : null}
    {data && !data.rows.length ? <Empty>{status || query ? "Nothing matches this filter." : "No customer metal has been borrowed."}</Empty> : null}
    {data?.rows.length ? <div className="overflow-x-auto"><table className="industrial-table"><thead><tr><th>Number</th><th>Customer</th><th>Used for</th><th>Borrowed</th><th>To put back</th><th>Put back by</th><th>Status</th></tr></thead>
      <tbody>{data.rows.map(row => <tr key={row.id}><td><Link className="font-bold underline" href={`/inventory/customer-metal/borrows/${row.id}`}>{row.number}</Link></td><td>{row.customer}</td><td>{row.job ?? "—"}</td>
        <td>{formatWeight(row.kg)}</td><td>{formatWeight(row.outstanding_kg)}</td><td>{formatDate(row.replace_by)}</td><td><StatusPill row={row} /></td></tr>)}</tbody></table></div> : null}
    {data ? <Pager page={data.page} total={data.total} onPage={setPage} /> : null}
  </Section>;
}

export function BorrowRequest({ jobs, earliest }: { jobs: { id: string; label: string }[]; earliest: string }) {
  const router = useRouter();
  const { data: receipts, error, loading } = usePendingRead("customer_metal_borrow_command", "receipts", {});
  const [receipt, setReceipt] = useState("");
  const [note, setNote] = useState<{ tone: "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const chosen = receipts?.find(row => row.receipt_id === receipt);
  if (loading && !receipts) return <Loading what="customer metal" />;
  if (error) return <Failure text={error} />;
  if (!receipts?.length) return <Empty>No accepted customer metal is free to borrow.</Empty>;
  return <form className="space-y-4" onSubmit={async event => {
    const values = formValues(event);
    setBusy(true); setNote(null);
    const result = await pendingCall("customer_metal_borrow_command", "request", { request_id: requestId, receipt_id: receipt, borrowing_job_id: values.job, quantity_kg: Number(values.kg), reason: values.reason, customer_consent: values.consent, replace_by: values.replace_by });
    if (result.success) return router.push(`/inventory/customer-metal/borrows/${result.data.id}`);
    setBusy(false); setNote({ tone: "error", text: result.error });
  }}>
    <Section title="Metal">
      <Field label="Customer's receipt"><select className={inputClass} required value={receipt} onChange={event => setReceipt(event.target.value)}><option value="" disabled>Choose a receipt</option>
        {receipts.map(row => <option key={row.receipt_id} value={row.receipt_id}>{row.customer}: {row.receipt}, {row.alloy}, {formatWeight(row.usable_kg)} free</option>)}</select></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Weight to borrow (kg)" hint={chosen ? `Up to ${formatWeight(chosen.usable_kg)}` : undefined}><input className={inputClass} name="kg" type="number" inputMode="decimal" min="0.001" step="0.001" max={chosen?.usable_kg} required /></Field>
        <Field label="Put back by"><input className={inputClass} name="replace_by" type="date" min={earliest} required /></Field>
      </div>
    </Section>
    <Section title="Use">
      <Field label="Production job"><select className={inputClass} name="job" required defaultValue=""><option value="" disabled>Choose a job</option>{jobs.map(job => <option key={job.id} value={job.id}>{job.label}</option>)}</select></Field>
      <Field label="Why is it needed?"><textarea className={`${inputClass} py-2`} name="reason" rows={2} required minLength={10} maxLength={500} /></Field>
      <Field label="Customer's consent" hint="Who agreed, how and when"><input className={inputClass} name="consent" required minLength={5} maxLength={300} /></Field>
    </Section>
    <Message value={note} />
    <button className={buttonClass} disabled={busy}>Send for approval</button>
  </form>;
}

export function BorrowDetail({ id }: { id: string }) {
  const { data, error, loading, reload } = usePendingRead("customer_metal_borrow_command", "get", { id });
  const { note, busy, save, requestId } = usePendingWrite(reload);
  const [refusing, setRefusing] = useState<"refuse" | "cancel" | null>(null);
  if (loading && !data) return <Loading what="the record" />;
  if (!data) return <Failure text={error ?? "This record is not available."} />;
  const facts: [string, ReactNode][] = [
    ["Customer", <Link key="c" className="underline" href={`/customers/${data.customer_id}`}>{data.customer}</Link>], ["Receipt", `${data.receipt} (${data.alloy})`],
    ["Used for", <Link key="j" className="underline" href={`/production/${data.job_id}`}>{[data.job, data.order].filter(Boolean).join(" · ") || "Production job"}</Link>],
    ["Borrowed", formatWeight(data.kg)], ["Put back", formatWeight(data.replaced_kg)], ["Still to put back", formatWeight(data.outstanding_kg)], ["Put back by", formatDate(data.replace_by)],
    ["Reason", data.reason], ["Customer's consent", data.consent], ["Asked by", `${data.requested_by ?? "Staff"}, ${when(data.requested_at)}`],
    ...(data.decided_at ? [["Decided by", `${data.decided_by ?? "Staff"}, ${when(data.decided_at)}${data.note ? `. ${data.note}` : ""}`] as [string, string]] : []),
  ];
  return <div className="space-y-4">
    <Section title={data.number} actions={<StatusPill row={data} />}>
      <dl className="grid gap-3 sm:grid-cols-2">{facts.map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs font-semibold text-neutral-600">{label}</dt><dd className="break-words">{value}</dd></div>)}</dl>
      <Message value={note} />
      {refusing ? <form className="flex flex-wrap items-end gap-2" onSubmit={event => { save("customer_metal_borrow_command", refusing, { id, note: formValues(event).note }, refusing === "refuse" ? "Refused." : "Request cancelled."); setRefusing(null); }}>
        <div className="min-w-56 flex-1"><Field label="Reason"><input className={inputClass} name="note" required minLength={3} maxLength={300} /></Field></div><button className={buttonClass} disabled={busy}>{refusing === "refuse" ? "Refuse request" : "Cancel request"}</button></form>
        : <div className="flex flex-wrap gap-2">
          {data.can_decide ? <><button type="button" className={buttonClass} disabled={busy} onClick={() => save("customer_metal_borrow_command", "approve", { id }, `${formatWeight(data.kg)} may be used.`)}>Approve {formatWeight(data.kg)}</button><button type="button" className={secondaryClass} onClick={() => setRefusing("refuse")}>Refuse</button></> : null}
          {data.can_cancel && !data.can_decide ? <button type="button" className={secondaryClass} onClick={() => setRefusing("cancel")}>Cancel request</button> : null}
        </div>}
    </Section>
    {data.can_replace ? <Section title="Put metal back"><form key={data.replaced_kg} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={event => {
      const values = formValues(event);
      save("customer_metal_borrow_command", "replace", { id, request_id: requestId, quantity_kg: Number(values.kg), reference: values.reference }, "Recorded.");
    }}>
      <Field label="Weight put back (kg)"><input className={inputClass} name="kg" type="number" inputMode="decimal" min="0.001" step="0.001" max={data.outstanding_kg} required /></Field>
      <Field label="Receipt or heat it came from"><input className={inputClass} name="reference" required minLength={3} maxLength={60} /></Field>
      <button className={buttonClass} disabled={busy}>Record</button></form></Section> : null}
    <Section title="Movements">{data.movements.length ? <ul className="divide-y rounded-xl border">{data.movements.map(row => <li key={row.id} className="flex flex-wrap justify-between gap-2 p-3 text-sm">
      <span className="font-semibold">{row.kind === "borrow" ? "Taken" : "Put back"}: {formatWeight(row.kg)}{row.reference ? ` · ${row.reference}` : ""}</span><span className="text-neutral-600">{row.by ?? "Staff"}, {when(row.at)}</span></li>)}</ul> : <Empty>No metal has moved yet.</Empty>}</Section>
  </div>;
}
