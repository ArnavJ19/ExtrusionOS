import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { inventoryAuthorityAction } from "@/lib/actions/inventory-authority";
import { INVENTORY_READERS, inr, kg, reconciled, traceSchema } from "@/lib/inventory/authority";
import { RecordHistory } from "@/components/modules/shared/record-history";

const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const when = (v: string | null) => v ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—";
const words = (v: string | null) => (v ?? "—").replace(/_/g, " ");

export default async function BundleTracePage({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(INVENTORY_READERS as readonly string[]).includes(context.role)) redirect("/inventory");
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const result = await inventoryAuthorityAction({ command: "retail.trace", stock_batch_id: id });
  const t = result.success ? traceSchema.safeParse(result.data).data : undefined;
  const b = t?.balance;
  return <div className="space-y-5">
    <PageHeader title={t ? `Bundle ${t.root.bundle_number ?? t.root.id.slice(0, 8)}` : "Bundle trace"}
      description="Where this bundle went: transfers, receipt, splits into smaller bundles or single pieces, counter sales, invoices and payment, with a kg balance."
      backHref="/inventory/retail" backLabel="Retail counters" />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p>
      : !t || !b ? <p role="alert" className={alert}>The trace could not be read. Refresh and retry.</p> : <>
      <section className={`${box} space-y-3`} aria-labelledby="balance-heading">
        <h2 id="balance-heading" className="font-bold">Kg balance</h2>
        <p className={`rounded-2xl p-3 text-sm font-bold ${reconciled(b.unexplained_kg) ? "bg-emerald-50 text-emerald-900" : "bg-rose-50 text-rose-900"}`}>
          {reconciled(b.unexplained_kg) ? "Reconciled: every kg is accounted for." : `${kg(Math.abs(b.unexplained_kg))} ${b.unexplained_kg > 0 ? "is not accounted for" : "more than the bundle started with is recorded"}.`}</p>
        <dl className="grid gap-3 text-sm sm:grid-cols-4">
          {[["Started", b.started_kg], ["Merged in", b.merged_in_kg], ["Split / merge variance", b.transformation_variance_kg], ["Sold at the counter", b.sold_at_counter_kg],
            ["Dispatched otherwise", b.dispatched_otherwise_kg], ["On hand", b.on_hand_kg], ["Scrapped", b.scrapped_kg], ["Consumed on reservations (shown only)", b.consumed_against_reservations_kg]]
            .map(([name, value]) => <div key={name as string}><dt className="text-xs text-slate-500">{name}</dt><dd className="font-semibold">{kg(value as number)}</dd></div>)}
        </dl>
        <p className="text-xs text-slate-500">{b.basis}{b.includes_merge ? " This lineage includes a merge with other bundles." : ""}</p>
        {t.financial ? <p className="text-sm"><span className="font-semibold">Invoiced</span> {inr(t.financial.invoiced)} · <span className="font-semibold">paid</span> {inr(t.financial.paid)} · <span className="font-semibold">due</span> {inr(t.financial.balance_due)} ({t.financial.invoices} invoices)</p> : null}
      </section>

      <section className={`${box} space-y-2`} aria-labelledby="transfers-heading">
        <h2 id="transfers-heading" className="font-bold">Transfers and receipt</h2>
        {t.transfers.length ? <ul>{t.transfers.map((x) => <li key={`${x.transfer_id}:${x.bundle}`} className="border-t py-2 text-sm first:border-t-0">
          <p className="font-semibold">{x.transfer_number} · {x.from ?? "—"} → {x.to ?? "—"}{x.to_retail ? <span className="ml-1 rounded-full bg-sky-100 px-2 text-xs font-bold text-sky-900">retail</span> : null}</p>
          <p className="text-slate-600">{x.bundle} · {x.pieces} pieces · {kg(x.kg)} · line {words(x.line_state)} · issued {when(x.issued_at)} · received {when(x.received_at)}{x.document ? ` · ${words(x.document)}` : ""}</p></li>)}</ul>
          : <p className="text-sm text-slate-500">This bundle was not moved on a transfer.</p>}
      </section>

      <section className={`${box} space-y-2`} aria-labelledby="splits-heading">
        <h2 id="splits-heading" className="font-bold">Splits and merges</h2>
        {t.transformations.length ? <ul>{t.transformations.map((x) => <li key={x.id} className="border-t py-2 text-sm first:border-t-0">
          <p className="font-semibold">{x.kind === "split" ? "Split" : "Merge"} · {when(x.recorded_at)} · {kg(x.input_kg)} in, {kg(x.output_kg)} out{x.variance_kg ? ` (${kg(x.variance_kg)}: ${x.variance_reason ?? "no reason"})` : ""}{x.status === "reversed" ? " · reversed" : ""}</p>
          <p className="text-slate-600">{(x.outputs ?? []).map((o) => `${o.bundle ?? "untagged"} (${o.pieces} pcs, ${kg(o.kg)})`).join(", ")}</p></li>)}</ul>
          : <p className="text-sm text-slate-500">Not split or merged.</p>}
      </section>

      <section className={`${box} space-y-2`} aria-labelledby="bundles-heading">
        <h2 id="bundles-heading" className="font-bold">Bundles in this lineage</h2>
        <div className="overflow-x-auto"><table className="w-full min-w-[40rem] text-left text-sm">
          <thead><tr className="text-xs uppercase text-slate-500"><th className="p-2">Bundle</th><th className="p-2">Status</th><th className="p-2">Site</th><th className="p-2">Pieces</th><th className="p-2">Kg</th><th className="p-2">Sold</th></tr></thead>
          <tbody>{t.bundles.map((x) => <tr key={x.id} className="border-t">
            <td className="p-2 font-semibold">{x.id === t.root.id ? x.bundle_number : <Link className="underline" href={`/inventory/retail/${x.id}`}>{x.bundle_number ?? x.id.slice(0, 8)}</Link>}
              {x.single_piece ? <span className="ml-1 rounded-full bg-slate-100 px-2 text-xs">single piece</span> : null}</td>
            <td className="p-2">{words(x.status)}{x.qc_status && !["released", "not_required"].includes(x.qc_status) ? ` · QC ${words(x.qc_status)}` : ""}</td>
            <td className="p-2">{x.site ?? "—"}{x.retail ? " (retail)" : ""}</td><td className="p-2">{x.pieces}</td><td className="p-2">{kg(x.kg)}</td><td className="p-2">{x.sold ? "Yes" : "—"}</td></tr>)}</tbody>
        </table></div>
      </section>

      <section className={`${box} space-y-2`} aria-labelledby="sales-heading">
        <h2 id="sales-heading" className="font-bold">Counter sales and invoices</h2>
        {t.sales.length ? <ul>{t.sales.map((s) => <li key={`${s.invoice_id}:${s.bundle_id}`} className="border-t py-2 text-sm first:border-t-0">
          <p className="font-semibold"><Link className="underline" href={`/invoices/${s.invoice_id}`}>{s.invoice_number ?? s.invoice_id.slice(0, 8)}</Link> · {s.customer ?? "—"} · {when(s.posted_at)}</p>
          <p className="text-slate-600">{s.bundle} · {s.pieces} pieces · {kg(s.kg)} · invoice {words(s.invoice_status)}
            {s.grand_total !== undefined ? ` · ${inr(s.grand_total)}, paid ${inr(s.amount_paid)}, due ${inr(s.balance_due)}` : ""}</p></li>)}</ul>
          : <p className="text-sm text-slate-500">Nothing from this bundle has been sold at a counter.</p>}
      </section>
    </>}
    <RecordHistory type="profile_stock_batches" id={id} />
  </div>;
}
