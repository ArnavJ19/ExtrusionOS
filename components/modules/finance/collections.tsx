"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { apWrite, buttonClass, Empty, Failure, inputClass, Loading, Message, Pager, Pill, Section, useApRead } from "@/components/modules/order-to-cash/ui";
import { fmtDay, inr, whatsappLink } from "@/lib/order-to-cash/commands";
import { invoiceUpiUri } from "@/lib/financials/upi";

type Row = {
  id: string; invoice_number: string; customer_id: string; customer: string; salesperson: string; phone: string | null;
  due_on: string; expected_on: string; balance: number; days_overdue: number; state: string;
  promise_on: string | null; remaining_promise: number; disputed_amount: number | null;
  statement_id: string | null; statement_through: string | null;
  upi_id: string | null; payee_name: string | null; reference: string | null; payment_link?: string | null;
  interest_apr: number | null; interest_estimate: number | null; msme_deadline: string | null; terms_note: string | null;
};
type Queue = {
  rows: Row[]; total_count: number; today: string; outstanding: number; overdue: number; broken: number; can_edit_terms: boolean;
  age_1_30: number; age_31_60: number; age_61_plus: number;
};
type Notice = { tone: "ok" | "error"; text: string } | null;

function CollectionCard({ row, canEdit, reload }: { row: Row; canEdit: boolean; reload: () => Promise<void> }) {
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, startTransition] = useTransition();
  const upi = row.upi_id && row.payee_name && row.reference
    ? invoiceUpiUri({ upi_id: row.upi_id, payee_name: row.payee_name, reference: row.reference, invoice_number: row.invoice_number, balance: row.balance })
    : null;
  const paymentLink = row.payment_link ?? upi;
  const message = `Hello ${row.customer}, invoice ${row.invoice_number} has ${inr(row.balance)} outstanding, due ${fmtDay(row.due_on)}.`
    + (paymentLink ? `\nPay here ${paymentLink}` : "")
    + (row.statement_through ? `\nAccount statement through ${fmtDay(row.statement_through)} is available.` : "");
  const whatsapp = whatsappLink(row.phone, message);
  const statement = row.statement_id ? `/api/pdf/statement/${row.statement_id}` : null;
  const flagged = ["Broken promise", "Disputed"].includes(row.state);
  async function shareStatement() {
    if (!statement) return;
    try {
      const response = await fetch(statement);
      if (!response.ok) throw new Error("Statement unavailable.");
      const file = new File([await response.blob()], "account-statement.pdf", { type: "application/pdf" });
      if (!navigator.canShare?.({ files: [file] })) {
        setNotice({ tone: "error", text: "Download the statement and attach it in WhatsApp." });
        return;
      }
      await navigator.share({ text: message, files: [file] });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      setNotice({ tone: "error", text: "Download the statement and attach it in WhatsApp." });
    }
  }
  return <article className="min-w-0 space-y-3 rounded-xl border p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0"><Link href={`/invoices/${row.id}`} className="font-bold underline">{row.invoice_number}</Link>
        <p className="break-words text-sm text-neutral-600">{row.customer} / {row.salesperson}</p></div>
      <Pill value={flagged ? "blocked" : "open"} label={row.state} />
    </div>
    <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
      <div><dt className="text-neutral-600">Outstanding</dt><dd className="font-bold">{inr(row.balance)}</dd></div>
      <div><dt className="text-neutral-600">Due</dt><dd>{fmtDay(row.due_on)}{row.days_overdue > 0 ? ` / ${row.days_overdue}d late` : null}</dd></div>
      <div><dt className="text-neutral-600">Expected</dt><dd>{fmtDay(row.expected_on)}</dd></div>
      <div><dt className="text-neutral-600">Last promise</dt><dd>{row.promise_on ? `${fmtDay(row.promise_on)} / ${inr(row.remaining_promise)} left` : "None"}</dd></div>
    </dl>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      {Number(row.disputed_amount) > 0 ? <span>Disputed <b>{inr(row.disputed_amount)}</b></span> : null}
      {row.interest_estimate != null ? <span>Estimated terms interest <b>{inr(row.interest_estimate)}</b></span> : null}
      {row.msme_deadline ? <span>Confirmed MSME deadline <b>{fmtDay(row.msme_deadline)}</b></span> : null}
    </div>
    <Message value={notice} />
    <div className="flex flex-wrap items-center gap-x-4 text-sm">
      {whatsapp ? <a href={whatsapp} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center font-bold underline">Open WhatsApp reminder</a> : null}
      {statement ? <><a href={statement} download className="inline-flex min-h-11 items-center underline">Download statement</a>
        <button type="button" className="min-h-11 underline" onClick={() => void shareStatement()}>Share with statement</button></> : null}
      <Link href="/tasks/coordination/database?view=collections" className="inline-flex min-h-11 items-center underline">Payment promises</Link>
    </div>
    {canEdit ? <details className="rounded-xl border px-3">
      <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold">Confirmed buyer terms</summary>
      <form className="grid gap-2 pb-3 sm:grid-cols-2" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const apr = String(form.get("interest_apr") ?? "");
        const deadline = String(form.get("msme_deadline") ?? "");
        startTransition(async () => {
          if (await apWrite("fs_finance_collections", "collection_terms", { invoice_id: row.id, note: form.get("note"),
            ...(apr ? { interest_apr: Number(apr) } : {}), ...(deadline ? { msme_deadline: deadline } : {}) }, setNotice, "Buyer terms recorded.")) await reload();
        });
      }}>
        <label className="text-sm font-semibold">Agreed interest (% per year)<input name="interest_apr" className={inputClass} type="number" min="0" max="100" step="0.01" defaultValue={row.interest_apr ?? ""} /></label>
        <label className="text-sm font-semibold">MSME deadline confirmed by accounts<input name="msme_deadline" className={inputClass} type="date" defaultValue={row.msme_deadline ?? ""} /></label>
        <label className="text-sm font-semibold sm:col-span-2">Terms evidence<input name="note" className={inputClass} minLength={10} maxLength={500} required defaultValue={row.terms_note ?? ""} /></label>
        <button className={buttonClass} disabled={busy}>Save buyer terms</button>
      </form>
    </details> : null}
  </article>;
}

export function Collections() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState("action");
  const read = useApRead<Queue>("fs_finance_collections", "collection_queue", { page, mode, search });
  return <Section title="Receivables and follow-ups" actions={<div className="flex flex-wrap gap-x-4 text-sm">
    <Link className="inline-flex min-h-11 items-center underline" href="/orders/credit">Credit approvals</Link>
    <Link className="inline-flex min-h-11 items-center underline" href="/payments/receipts">Receipts and advances</Link>
    <Link className="inline-flex min-h-11 items-center underline" href="/payments/cash-forecast">Cash forecast</Link>
  </div>}>
    <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
      event.preventDefault(); const form = new FormData(event.currentTarget); setSearch(String(form.get("search") ?? "").trim()); setPage(1);
    }}>
      <label className="min-w-0 flex-1 text-sm font-semibold">Customer, invoice or salesperson<input name="search" className={inputClass} maxLength={100} /></label>
      <button className={buttonClass}>Search</button>
      <label className="w-full text-sm font-semibold sm:w-44">Queue<select className={inputClass} value={mode} onChange={event => { setMode(event.target.value); setPage(1); }}>
        <option value="action">Due for follow-up</option><option value="all">All open invoices</option><option value="msme">MSME deadline passed</option>
      </select></label>
    </form>
    {read.error ? <Failure text={read.error} /> : !read.data ? <Loading what="collections" /> : <>
      <dl className="grid grid-cols-2 gap-2 rounded-xl bg-neutral-50 p-3 text-sm sm:grid-cols-5">
        <div><dt>Open receivables</dt><dd className="font-bold">{inr(read.data.outstanding)}</dd></div>
        <div><dt>1-30 days overdue</dt><dd className="font-bold">{inr(read.data.age_1_30)}</dd></div>
        <div><dt>31-60 days overdue</dt><dd className="font-bold">{inr(read.data.age_31_60)}</dd></div>
        <div><dt>61+ days overdue</dt><dd className="font-bold">{inr(read.data.age_61_plus)}</dd></div>
        <div><dt>Broken promises</dt><dd className="font-bold">{read.data.broken}</dd></div>
      </dl>
      {read.data.rows.length ? read.data.rows.map(row => <CollectionCard key={row.id} row={row} canEdit={read.data!.can_edit_terms} reload={read.reload} />) : <Empty>No open invoices match this queue.</Empty>}
      <Pager page={page} total={read.data.total_count} onPage={setPage} />
    </>}
  </Section>;
}
