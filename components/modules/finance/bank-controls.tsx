"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { apWrite, buttonClass, Empty, Failure, inputClass, Loading, Message, Pager, Section, useApRead } from "@/components/modules/order-to-cash/ui";
import { fmtDay, inr } from "@/lib/order-to-cash/commands";

type Notice = { tone: "ok" | "error"; text: string } | null;
type BankSetup = {
  merchant: { upi_id: string; payee_name: string } | null;
  can_configure: boolean;
  statements: { id: string; source_name: string; account_label: string | null; period_to: string }[];
  balance: { date: string; amount: number; account: string } | null;
};
type Debit = {
  id: string;
  txn_date: string;
  amount: number;
  reference: string | null;
  narration: string;
  candidates: { id: string; label: string; reference: string | null; payment_date: string }[];
};

function DebitRow({ line, refresh }: { line: Debit; refresh: () => Promise<void> }) {
  const [payment, setPayment] = useState("");
  const [message, setMessage] = useState<Notice>(null);
  const [busy, startTransition] = useTransition();
  return <article className="min-w-0 space-y-2 rounded-xl border p-3">
    <p className="font-bold">{inr(line.amount)} <span className="text-sm font-normal">{fmtDay(line.txn_date)}</span></p>
    <p className="break-words text-sm text-neutral-600">{line.narration} {line.reference ? `/ ${line.reference}` : null}</p>
    <Message value={message} />
    {line.candidates.length ? <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-1 text-sm font-semibold">Posted expense payment
        <select className={inputClass} value={payment} onChange={event => setPayment(event.target.value)}>
          <option value="">Choose a payment</option>
          {line.candidates.map(p => <option key={p.id} value={p.id}>{p.label} / {fmtDay(p.payment_date)} {p.reference}</option>)}
        </select>
      </label>
      <button type="button" className={buttonClass} disabled={!payment || busy} onClick={() => startTransition(async () => {
        if (await apWrite("fs_finance_bank", "match_debit", { line_id: line.id, payment_id: payment }, setMessage)) await refresh();
      })}>Confirm debit match</button>
    </div> : <Link className="inline-flex min-h-11 items-center text-sm font-semibold underline" href="/expenses">Review expenses and record the payment</Link>}
  </article>;
}

export function FinanceBankControls({ revision = 0 }: { revision?: number }) {
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState<Notice>(null);
  const [busy, startTransition] = useTransition();
  const read = useApRead<BankSetup>("fs_finance_bank", "bank_setup", {}, [revision]);
  const debits = useApRead<{ rows: Debit[]; total_count: number }>("fs_finance_bank", "bank_debits", { page }, [revision]);
  const setup = read.data;
  const statements = setup?.statements.filter(s => s.account_label) ?? [];
  function submit(event: React.FormEvent<HTMLFormElement>, command: "save_merchant" | "record_balance") {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = command === "save_merchant"
      ? { upi_id: form.get("upi_id"), payee_name: form.get("payee_name") }
      : { statement_id: form.get("statement_id"), balance: Number(form.get("balance")) };
    startTransition(async () => {
      if (await apWrite("fs_finance_bank", command, payload, setMessage, command === "save_merchant" ? "Merchant UPI saved." : "Statement closing balance recorded.")) {
        await read.reload();
      }
    });
  }

  return <>
    <Section id="bank-debits" title="Outgoing bank payments" description="Match each bank debit to a posted expense payment. Month close uses these matches.">
      {debits.error ? <Failure text={debits.error} /> : debits.loading && !debits.data ? <Loading what="bank debits" /> : debits.data?.rows.length
        ? debits.data.rows.map(line => <DebitRow key={line.id} line={line} refresh={debits.reload} />)
        : <Empty>No unmatched outgoing bank payments.</Empty>}
      {debits.data ? <Pager total={debits.data.total_count} page={page} onPage={setPage} /> : null}
    </Section>
    <Section id="bank-settings" title="Bank balance and invoice payment settings">
      <Message value={message} />
      {read.error ? <Failure text={read.error} /> : !setup ? <Loading what="bank settings" /> : <>
        <p className="text-sm">Latest recorded closing balance {setup.balance
          ? <b>{inr(setup.balance.amount)} / {setup.balance.account} / {fmtDay(setup.balance.date)}</b> : <b>Unavailable</b>}.
          {" "}<Link href="/payments/cash-forecast" className="underline">Open the cash forecast</Link></p>
        <form className="grid gap-2 sm:grid-cols-3 sm:items-end" onSubmit={event => submit(event, "record_balance")}>
          <label className="text-sm font-semibold">Statement account<select name="statement_id" className={inputClass} required>
            <option value="">Choose an imported statement</option>
            {statements.map(s => <option key={s.id} value={s.id}>{s.account_label} / {fmtDay(s.period_to)}</option>)}
          </select></label>
          <label className="text-sm font-semibold">Statement closing balance<input name="balance" className={inputClass} type="number" step="0.01" required /></label>
          <button className={buttonClass} disabled={busy || !statements.length}>Record closing balance</button>
        </form>
        <p className="text-xs text-neutral-600">Include a bank account label with statement imports. A verified single-account balance from yesterday can open the forecast.</p>
        {setup.can_configure ? <details className="rounded-xl border p-3">
          <summary className="min-h-11 cursor-pointer py-2 text-sm font-bold">Invoice UPI settings</summary>
          <form key={setup.merchant?.upi_id ?? "new"} className="grid gap-2 sm:grid-cols-3 sm:items-end" onSubmit={event => submit(event, "save_merchant")}>
            <label className="text-sm font-semibold">Merchant UPI ID<input name="upi_id" className={inputClass} defaultValue={setup.merchant?.upi_id} required /></label>
            <label className="text-sm font-semibold">Payee name<input name="payee_name" className={inputClass} defaultValue={setup.merchant?.payee_name} required /></label>
            <button className={buttonClass} disabled={busy}>Save merchant UPI</button>
          </form>
        </details> : null}
      </>}
    </Section>
  </>;
}
