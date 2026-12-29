"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { fmtWhen, inr } from "@/lib/order-to-cash/commands";
import { buttonClass, Empty, Failure, inputClass, Loading, Message, Pager, Pill, Section, useApRead } from "@/components/modules/order-to-cash/ui";

type Row = {
  ledger: string | null; eos: number; tally: number | null; difference: number | null; state: string;
} & ({ party_kind: "customer" | "supplier"; party_id: string; party_name: string } |
  { party_kind?: undefined; customer_id: string; customer: string });

type Read = {
  imported: boolean; total_count: number; differences: number; export_changed: boolean;
  recorded_at: string; recorded_by: string; file_sha256: string;
  rows: Row[];
};

export type TrialBalanceUpload = (form: FormData) => Promise<{ success: true } | { success: false; error: string }>;

export function TallyReconciliation({ initialDate, revision, upload }: { initialDate: string; revision?: number; upload: TrialBalanceUpload }) {
  const [period, setPeriod] = useState(initialDate);
  const [page, setPage] = useState(1);
  const [busy, startTransition] = useTransition();
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const read = useApRead<Read>("fs_finance_tally", "reconciliation", { period_end: period, page }, [revision]);
  const data = read.data;
  return <Section id="tally-reconciliation" title="Tally trial balance reconciliation" description="Compare closing customer and purchase-linked supplier balances as of the selected date. Debit balances are positive and credit balances are negative. Other supplier expenses need separate review."
    actions={<Link href="/invoices/periods" className="inline-flex min-h-11 items-center text-sm font-bold underline">Month close</Link>}>
    <form className="grid gap-2 sm:grid-cols-3 sm:items-end" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      startTransition(async () => {
        const result = await upload(form);
        if (!result.success) setMessage({ tone: "error", text: result.error });
        else { setMessage({ tone: "ok", text: "Trial balance imported and compared." }); await read.reload(); }
      });
    }}>
      <label className="text-sm font-semibold">Closing date<input className={inputClass} type="date" name="period_end" value={period} required
        onChange={event => { if (event.target.value) { setPeriod(event.target.value); setPage(1); setMessage(null); } }} /></label>
      <label className="text-sm font-semibold">Trial balance CSV<input className={`${inputClass} py-2`} type="file" name="file" accept=".csv,text/csv" required /></label>
      <button className={buttonClass} disabled={busy}>{busy ? "Importing..." : "Import and reconcile"}</button>
    </form>
    <p className="text-xs text-neutral-600">Use Ledger, Closing Debit and Closing Credit columns, or Ledger and Closing Balance with Dr or Cr amounts.</p>
    <Message value={message} />
    {read.error ? <Failure text={read.error} /> : read.loading ? <Loading what="trial balance" /> : !data?.imported ? <Empty>No trial balance imported for this date.</Empty> : <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Pill value={data.differences || data.export_changed ? "blocked" : "posted"}
          label={data.differences ? `${data.differences} ledger difference(s)` : data.export_changed ? "Reimport needed" : "Reconciled"} />
        <span>Imported by {data.recorded_by} / {fmtWhen(data.recorded_at)}</span>
        <code title={data.file_sha256} className="text-xs text-neutral-600">SHA-256 {data.file_sha256.slice(0, 12)}</code>
      </div>
      {data.export_changed ? <p className="text-sm font-semibold text-amber-900">Vouchers changed after this import. Refresh the trial balance in Tally and import it again.</p> : null}
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[620px] text-left text-sm">
          <thead className="bg-neutral-50 text-neutral-700"><tr>{["Customer / supplier", "Tally ledger", "ExtrusionOS", "Tally", "Difference", "Result"].map(h => <th className="p-2" key={h}>{h}</th>)}</tr></thead>
          <tbody>{data.rows.map(row => {
            const isSupplier = row.party_kind === "supplier";
            const partyId = row.party_kind ? row.party_id : row.customer_id;
            const partyName = row.party_kind ? row.party_name : row.customer;
            const partial = isSupplier && ["Other supplier expenses need review", "Supplier bill history needs review"].includes(row.state);
            return <tr key={`${isSupplier ? "supplier" : "customer"}:${partyId}`} className="border-t">
              <td className="p-2"><Link className="font-semibold underline" href={`/${isSupplier ? "vendors" : "customers"}/${partyId}`}>{partyName}</Link></td>
              <td className="p-2">{row.ledger ?? "Unmapped"}</td><td className="p-2">{inr(row.eos)}{partial ? <span className="block text-xs">Partial balance</span> : null}</td>
              <td className="p-2">{row.tally == null ? "Missing" : inr(row.tally)}</td><td className="p-2">{row.difference == null ? "—" : inr(row.difference)}</td>
              <td className="p-2"><Pill value={row.state === "Matched" ? "posted" : "blocked"} label={row.state} /></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <Pager page={page} total={data.total_count} onPage={setPage} />
    </>}
  </Section>;
}
