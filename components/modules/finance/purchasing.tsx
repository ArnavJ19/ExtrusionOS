"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { apWrite, buttonClass, Empty, Failure, inputClass, Loading, Message, Pager, Section, useApRead } from "@/components/modules/order-to-cash/ui";
import { fmtDay, inr } from "@/lib/order-to-cash/commands";
import { roundWeight } from "@/lib/calculations/pcda/rounding";

type Notice = { tone: "ok" | "error"; text: string } | null;
type Terms = { purchase_order_line_id: string; grade: string; metal_rate: number; grade_discount: number; rate_reference: string };
type Trace = {
  commitment: { request_id: string; delivery_date: string; payment_days: number } | null;
  photos: { id: string; file_name: string }[];
  scrap_terms: Terms[];
  receipts: { id: string; receipt_date: string; reference: string | null; ticket: string | null; gross_kg: number | null; tare_kg: number | null;
    inspection: { grade?: string; moisture_percent?: number; attachment_deduction_kg?: number } | null; rejected: number }[];
  bills: { id: string; invoice_number: string; status: string; expense_ledger_id: string | null; total_amount: number;
    amount_paid: number | null; credited_amount: number | null; balance_amount: number | null; approval_status: string | null;
    tds_review: boolean | null; tcs_review: boolean | null; note: string | null }[];
};

export function VendorPaymentLedger({ vendorId }: { vendorId: string }) {
  const [page, setPage] = useState(1);
  const read = useApRead<{ outstanding: number; total_count: number; rows: {
    id: string; expense_number: string; invoice_number: string | null; invoice_date: string | null; approval_status: string;
    total_amount: number; amount_paid: number; credited_amount: number; refunded_amount: number; balance_amount: number;
  }[] }>("fs_finance_purchasing", "vendor_ledger", { vendor_id: vendorId, page });
  return <Section title="Supplier payment ledger">
    {read.error ? <Failure text={read.error} /> : read.loading ? <Loading what="supplier payments" /> : !read.data?.rows.length
      ? <Empty>No approved or pending bills.</Empty> : <>
        <p className="text-sm">Outstanding <b>{inr(read.data.outstanding)}</b></p>
        <div className="overflow-x-auto rounded-xl border"><table className="w-full min-w-[640px] text-left text-sm">
          <thead className="bg-neutral-50"><tr>{["Bill", "Date", "Total", "Paid", "Credits", "Refunds", "Balance"].map(h => <th key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>{read.data.rows.map(row => <tr key={row.id} className="border-t">
            <td className="p-2"><Link href={`/expenses/${row.id}`} className="font-bold underline">{row.invoice_number ?? row.expense_number}</Link>
              {row.approval_status === "pending_approval" ? <p className="text-xs text-neutral-600">Pending approval</p> : null}</td>
            <td className="p-2">{fmtDay(row.invoice_date)}</td>
            {[row.total_amount, row.amount_paid, row.credited_amount, row.refunded_amount, row.balance_amount]
              .map((amount, index) => <td key={index} className="p-2 tabular-nums">{inr(amount)}</td>)}
          </tr>)}</tbody>
        </table></div>
        <Pager page={page} total={read.data.total_count} onPage={setPage} />
      </>}
  </Section>;
}

export function ComparisonPurchase({ requestId, revision }: { requestId: string; revision: number }) {
  const [message, setMessage] = useState<Notice>(null);
  const [busy, startTransition] = useTransition();
  const read = useApRead<{ can_create?: boolean; order_id?: string }>("fs_finance_purchasing", "comparison_purchase", { request_id: requestId }, [revision]);
  return <Section title="Purchase requisition">
    <Message value={message} />
    {read.error ? <Failure text={read.error} /> : !read.data ? <Loading what="purchase order" />
      : read.data.order_id ? <Link className="inline-flex min-h-11 items-center text-sm font-semibold underline" href={`/vendors/purchasing?order_id=${read.data.order_id}`}>Open linked purchase order</Link>
      : read.data.can_create ? <button type="button" className={buttonClass} disabled={busy} onClick={() => startTransition(async () => {
        if (await apWrite("fs_finance_purchasing", "comparison_order", { request_id: requestId }, setMessage, "Draft purchase order created from the recommendation.")) await read.reload();
      })}>Create draft purchase order</button>
      : <p className="text-sm text-neutral-600">A current comparable recommendation is required before a purchasing user can create the order.</p>}
  </Section>;
}

export function PurchaseTrace({ orderId, status, lines, canPrice, canFinance, onPrice }: {
  orderId: string; status: string; lines: { id: string; unit: string; description: string }[];
  canPrice: boolean; canFinance: boolean; onPrice: () => Promise<unknown>;
}) {
  const [message, setMessage] = useState<Notice>(null);
  const [busy, startTransition] = useTransition();
  const read = useApRead<Trace>("fs_finance_purchasing", "purchase_trace", { order_id: orderId }, [status]);
  const data = read.data;
  const kgLines = lines.filter(line => line.unit === "kg");
  return <Section title="Receipt-to-payment trace">
    {read.error ? <Failure text={read.error} /> : !data ? <Loading what="purchase history" /> : <>
      {data.commitment ? <p className="text-sm"><Link className="font-bold underline" href={`/vendors/comparisons/${data.commitment.request_id}`}>Supplier comparison</Link>
        {" "}/ Delivery {fmtDay(data.commitment.delivery_date)} / {data.commitment.payment_days} credit days</p> : null}
      {data.scrap_terms.map(t => <p key={t.purchase_order_line_id} className="rounded-xl bg-neutral-50 p-3 text-sm">
        <b>{t.grade}</b> / Metal {inr(t.metal_rate)} less {inr(t.grade_discount)} = <b>{inr(t.metal_rate - t.grade_discount)}/kg</b> / {t.rate_reference}</p>)}
      {data.receipts.length ? <ul className="divide-y">{data.receipts.map(grn => <li key={grn.id} className="py-2 text-sm">
        <b>{fmtDay(grn.receipt_date)} / {grn.ticket ?? grn.reference ?? "Goods receipt"}</b>
        {grn.gross_kg != null && grn.tare_kg != null ? <p>Gross {grn.gross_kg} kg / Tare {grn.tare_kg} kg / Net {roundWeight(grn.gross_kg - grn.tare_kg)} kg</p> : null}
        {grn.inspection?.grade ? <p>{grn.inspection.grade} / Moisture {grn.inspection.moisture_percent}% / Attachments {grn.inspection.attachment_deduction_kg} kg</p> : null}
        {Number(grn.rejected) > 0 ? <p>Rejected quantity {grn.rejected}. Review the supplier credit against the posted bill.</p> : null}
      </li>)}</ul> : <Empty>No goods receipts yet.</Empty>}
      {data.bills.map(bill => <article className="space-y-1 rounded-xl border p-3 text-sm" key={bill.id}>
        <Link href={`/vendors/purchasing?bill_id=${bill.id}`} className="font-bold underline">{bill.invoice_number}</Link> / {bill.status}
        <p>Total {inr(bill.total_amount)}{bill.expense_ledger_id ? ` / Paid ${inr(bill.amount_paid)} / Credits ${inr(bill.credited_amount)} / Balance ${inr(bill.balance_amount)}` : ""}</p>
        {bill.note ? <p>{bill.tds_review ? "TDS review / " : ""}{bill.tcs_review ? "TCS review / " : ""}{bill.note}</p> : null}
        {canFinance && bill.expense_ledger_id ? <Link href={`/expenses/${bill.expense_ledger_id}`} className="inline-flex min-h-11 items-center underline">Open payments and supplier credits</Link> : null}
      </article>)}
      {canPrice && status === "draft" && kgLines.length ? <details className="rounded-xl border px-3">
        <summary className="min-h-11 cursor-pointer py-2 text-sm font-bold">Set scrap purchase price</summary>
        <Message value={message} />
        <form className="grid gap-2 pb-3 sm:grid-cols-2" onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          startTransition(async () => {
            const saved = await apWrite("fs_finance_purchasing", "scrap_terms", {
              line_id: form.get("line_id"), grade: form.get("grade"), metal_rate: Number(form.get("metal_rate")),
              grade_discount: Number(form.get("grade_discount")), rate_reference: form.get("rate_reference"),
            }, setMessage, "Scrap grade and PO rate saved.");
            if (saved) { await read.reload(); await onPrice(); }
          });
        }}>
          <label className="text-sm font-semibold">Purchase line<select name="line_id" className={inputClass} required>{kgLines.map(line => <option key={line.id} value={line.id}>{line.description}</option>)}</select></label>
          <label className="text-sm font-semibold">Scrap grade<input name="grade" className={inputClass} required maxLength={80} /></label>
          <label className="text-sm font-semibold">Metal rate per kg<input name="metal_rate" className={inputClass} type="number" min="0.01" step="0.01" required /></label>
          <label className="text-sm font-semibold">Grade discount per kg<input name="grade_discount" className={inputClass} type="number" min="0" step="0.01" required /></label>
          <label className="text-sm font-semibold">Metal rate reference<input name="rate_reference" className={inputClass} required maxLength={120} /></label>
          <button className={buttonClass} disabled={busy}>Save scrap pricing</button>
        </form>
      </details> : null}
    </>}
  </Section>;
}

export function ReceiptWeighbridgeFields({ orderId, lineId }: { orderId: string; lineId: string }) {
  const read = useApRead<Trace>("fs_finance_purchasing", "purchase_trace", { order_id: orderId });
  const scrap = read.data?.scrap_terms.find(t => t.purchase_order_line_id === lineId);
  return <details className="mt-4 rounded-xl border bg-white px-3" open={scrap ? true : undefined}>
    <summary className="min-h-11 cursor-pointer py-2 text-sm font-bold">Weighbridge and inspection {scrap ? `/ ${scrap.grade}` : ""}</summary>
    {read.error ? <Failure text={read.error} /> : null}
    <div className="grid gap-2 pb-3 sm:grid-cols-3">
      <label className="text-sm font-semibold">Weighbridge ticket<input name="weigh_ticket" className={inputClass} required={!!scrap} maxLength={80} /></label>
      <label className="text-sm font-semibold">Gross kg<input name="gross_kg" type="number" min="0.001" step="0.001" className={inputClass} required={!!scrap} /></label>
      <label className="text-sm font-semibold">Tare kg<input name="tare_kg" type="number" min="0" step="0.001" className={inputClass} required={!!scrap} /></label>
      {scrap ? <>
        <label className="text-sm font-semibold">Moisture %<input name="moisture_percent" type="number" min="0" max="100" step="0.01" className={inputClass} required /></label>
        <label className="text-sm font-semibold">Attachment deduction kg<input name="attachment_deduction_kg" type="number" min="0" step="0.001" className={inputClass} required /></label>
        <label className="text-sm font-semibold">Supplier inspection photo<select name="photo_id" className={inputClass} required>
          <option value="">Choose photo from supplier documents</option>{read.data?.photos.map(photo => <option value={photo.id} key={photo.id}>{photo.file_name}</option>)}
        </select></label>
      </> : null}
    </div>
  </details>;
}

export function BillFinanceReview({ billId, status }: { billId: string; status: string }) {
  const [message, setMessage] = useState<Notice>(null);
  const [busy, startTransition] = useTransition();
  const read = useApRead<{ can_approve: boolean; approved?: boolean; exceptions?: string[]; fingerprint?: string;
    tax_review?: { tds_review: boolean; tcs_review: boolean; note: string } | null }>("fs_finance_purchasing", "match_review", { bill_id: billId }, [status]);
  const review = read.data;
  return <Section title="Supplier bill controls">
    <Message value={message} />
    {read.error ? <Failure text={read.error} /> : null}
    {review?.exceptions?.length && !review.approved ? <ul className="list-disc pl-5 text-sm">{review.exceptions.map(e => <li key={e}>{e}</li>)}</ul> : null}
    {review?.approved ? <p className="text-sm font-bold text-emerald-700">Monetary variance approved. Run the three-way match again before posting.</p> : null}
    {review?.can_approve && !review.approved ? <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
      event.preventDefault(); const form = new FormData(event.currentTarget);
      startTransition(async () => {
        if (await apWrite("fs_finance_purchasing", "approve_match", { bill_id: billId, fingerprint: review.fingerprint, reason: form.get("reason") },
          setMessage, "Variance approved for the reviewed bill.")) await read.reload();
      });
    }}>
      <label className="min-w-0 flex-1 text-sm font-semibold">Monetary variance reason<input className={inputClass} name="reason" required minLength={10} maxLength={500} /></label>
      <button className={buttonClass} disabled={busy}>Approve monetary variance</button>
    </form> : null}
    {review ? <details className="rounded-xl border px-3">
      <summary className="min-h-11 cursor-pointer py-2 text-sm font-bold">TDS and TCS review</summary>
      <form className="space-y-2 pb-3" onSubmit={event => {
        event.preventDefault(); const form = new FormData(event.currentTarget);
        startTransition(async () => {
          if (await apWrite("fs_finance_purchasing", "tax_review", { bill_id: billId, tds_review: form.has("tds"),
            tcs_review: form.has("tcs"), note: form.get("note") }, setMessage, "Supplier tax review recorded.")) await read.reload();
        });
      }}>
        <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" name="tds" defaultChecked={review.tax_review?.tds_review} /> TDS to review</label>
        <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" name="tcs" defaultChecked={review.tax_review?.tcs_review} /> TCS to review</label>
        <label className="block text-sm font-semibold">Accounting note<input className={inputClass} name="note" defaultValue={review.tax_review?.note} required minLength={5} maxLength={500} /></label>
        <button className={buttonClass} disabled={busy}>Save tax review</button>
      </form>
    </details> : null}
  </Section>;
}
