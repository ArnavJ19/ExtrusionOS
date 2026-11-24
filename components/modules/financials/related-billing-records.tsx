import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { entityLink } from "@/lib/entities/registry";
import { createClient } from "@/lib/supabase/server";
import { formatCurrency, formatDate } from "@/lib/utils/format";
import { DetailRecordPages, detailPageRange, type DetailSearch } from "@/components/modules/shared/detail-record-pages";

export async function RelatedBillingRecords({ kind, id, search = {} }: { kind: "customer" | "order"; id: string; search?: DetailSearch }) {
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "financials")
    || !can(context.role, "read", kind === "order" ? "orders" : "customers")) return null;
  const db = await createClient();
  const key = kind === "customer" ? "customer_id" : "order_id";
  const path = kind === "customer" ? `/customers/${id}` : `/orders/${id}`;
  const paymentPage = detailPageRange(search, "receiptsPage");
  const [invoices, payments] = await Promise.all([
    db.from("invoices").select("id, invoice_number, invoice_date, grand_total, balance_due, status")
      .eq("company_id", context.companyId).eq(key, id).is("deleted_at", null)
      .order("invoice_date", { ascending: false }).order("id").limit(10),
    db.from("payments").select("id, reference_number, payment_date, amount, payment_type, payment_status, invoice:invoices!inner(invoice_number, customer_id, order_id, company_id, deleted_at)", { count: "exact" })
      .eq("company_id", context.companyId).eq("invoice.company_id", context.companyId).eq(`invoice.${key}`, id).is("invoice.deleted_at", null)
      .order("payment_date", { ascending: false }).order("id").range(paymentPage.from, paymentPage.to),
  ]);

  return <Card id="linked-billing-records" className="scroll-mt-20">
    <CardHeader><h2 className="section-title">Invoices and receipts</h2></CardHeader>
    <CardContent className="grid gap-5 lg:grid-cols-2">
      <section className="min-w-0 space-y-2">
        <h3 className="font-semibold">Recent invoices</h3>
        {invoices.error ? <p role="alert">Invoice history could not be loaded.</p> : !invoices.data?.length ? <p className="text-sm">No linked invoices.</p> :
          <ul className="divide-y text-sm">{invoices.data.map(row => <li key={row.id} className="space-y-1 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <Link className="break-words font-semibold underline" href={entityLink("invoice", row.id)?.href ?? "/invoices"}>{row.invoice_number}</Link>
              <Badge value={row.status} />
            </div>
            <p>{formatDate(row.invoice_date)} | {formatCurrency(row.grand_total)} | {formatCurrency(row.balance_due)} due</p>
          </li>)}</ul>}
        <Link className="text-sm font-semibold underline" href={`/invoices/database?${key}=${id}`}>View all invoices</Link>
      </section>
      <section className="min-w-0 space-y-2">
        <h3 className="font-semibold">Recent receipt entries</h3>
        {payments.error ? <p role="alert">Receipt history could not be loaded.</p> : !payments.data?.length ? <p className="text-sm">No linked receipt entries on this page.</p> :
          <ul className="divide-y text-sm">{payments.data.map(row => {
            const invoice = Array.isArray(row.invoice) ? row.invoice[0] : row.invoice;
            return <li key={row.id} className="space-y-1 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <Link className="break-all font-semibold underline" href={entityLink("payment", row.id)?.href ?? "/payments"}>{row.reference_number || "Receipt entry"}</Link>
                <Badge value={row.payment_type ?? "unknown"} /><Badge value={row.payment_status ?? "unknown"} />
              </div>
              <p>{formatDate(row.payment_date)} | {formatCurrency(row.amount)} | {invoice?.invoice_number}</p>
            </li>;
          })}</ul>}
        <p className="text-xs text-slate-600">Open an invoice to review its full settlement, including refunds and credits.</p>
        <DetailRecordPages search={search} field="receiptsPage" path={path} anchor="linked-billing-records" count={payments.count} label="receipts" />
      </section>
    </CardContent>
  </Card>;
}
