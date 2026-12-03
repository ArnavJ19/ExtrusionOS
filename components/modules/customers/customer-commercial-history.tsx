import Link from "next/link";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { DetailRecordPages, detailPageRange, type DetailSearch } from "@/components/modules/shared/detail-record-pages";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { createClient } from "@/lib/supabase/server";
import { formatCurrency, formatDate } from "@/lib/utils/format";
import { labelize, type SessionContext } from "@/types/app";

type CustomerCostRecord = {
  id: string; order_id: string; month_key: string; profile_name: string | null;
  rate_per_kg: number | null; gross_margin: number | null; order: { order_number: string };
};

export async function CustomerCommercialHistory({ id, context, search }: { id: string; context: SessionContext; search: DetailSearch }) {
  if (context.dealerId) return null;
  const showActivity = hasRouteAccess("/crm", context.role);
  const showOrders = hasRouteAccess("/orders", context.role);
  const showCost = hasRouteAccess("/profitability", context.role);
  if (!showActivity && !showOrders && !showCost) return null;

  const db = await createClient();
  const company = context.companyId;
  const costPage = detailPageRange(search, "customerCostsPage");
  const [latestActivity, openOrders, costs] = await Promise.all([
    showActivity ? db.from("sales_activities").select("activity_type,activity_date")
      .eq("company_id", company).eq("customer_id", id).order("activity_date", { ascending: false })
      .order("created_at", { ascending: false }).order("id").limit(1).maybeSingle() : null,
    showOrders ? db.from("orders_authorized").select("id", { count: "exact", head: true })
      .eq("company_id", company).eq("customer_id", id).is("deleted_at", null)
      .not("current_stage", "in", "(closed,cancelled)") : null,
    showCost ? db.from("order_cost_breakdown")
      .select("id,order_id,month_key,profile_name,rate_per_kg,gross_margin,order:orders!fs_order_cost_order_fk!inner(company_id,customer_id,deleted_at,order_number)", { count: "exact" })
      .eq("company_id", company).eq("order.company_id", company).eq("order.customer_id", id)
      .is("order.deleted_at", null).order("month_key", { ascending: false, nullsFirst: false })
      .order("id").range(costPage.from, costPage.to).overrideTypes<CustomerCostRecord[], { merge: false }>() : null,
  ]);

  return <Card id="customer-commercial-history" className="scroll-mt-32">
    <CardHeader><h2 className="section-title">Commercial history</h2></CardHeader>
    <CardContent className="space-y-4">
      <dl className="grid gap-4 sm:grid-cols-2">
        {openOrders ? <div><dt className="text-sm font-semibold text-slate-700">Open orders</dt>
          <dd>{openOrders.error ? "Unavailable" : openOrders.count ?? "Unavailable"}</dd>
          <Link href={`/orders/database?customer_id=${id}`} className="inline-flex min-h-11 items-center text-sm font-bold underline">Review customer orders</Link></div> : null}
        {latestActivity ? <div><dt className="text-sm font-semibold text-slate-700">Latest CRM contact</dt>
          <dd>{latestActivity.error ? "Unavailable" : latestActivity.data ? `${labelize(latestActivity.data.activity_type)} · ${formatDate(latestActivity.data.activity_date)}` : "No contact recorded"}</dd>
          <Link href={`/crm/customer/${id}`} className="inline-flex min-h-11 items-center text-sm font-bold underline">View contact history</Link></div> : null}
      </dl>
      {costs ? <section aria-label="Customer price and margin history">
        <h3 className="mb-2 font-bold">Recorded prices and margins</h3>
        {costs.error ? <p role="status">Cost records could not be loaded.</p> : costs.data?.length ? (
          <div className="overflow-x-auto rounded-xl border">
            <table className="industrial-table">
              <caption className="sr-only">Rates and gross margins from order cost records</caption>
              <thead><tr>{["Order", "Period", "Profile", "Rate per kg", "Gross margin"].map(heading => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
              <tbody>{costs.data.map(row => <tr key={row.id}>
                <td><Link className="font-semibold underline" href={`/profitability/orders/${row.order_id}`}>{row.order.order_number}</Link></td>
                <td>{row.month_key ?? "Unavailable"}</td><td>{row.profile_name ?? "Unavailable"}</td>
                <td>{row.rate_per_kg == null ? "Unknown" : formatCurrency(row.rate_per_kg)}</td>
                <td>{row.gross_margin == null ? "Unknown" : formatCurrency(row.gross_margin)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        ) : <p className="text-sm text-slate-700">No order costs recorded on this page.</p>}
        <DetailRecordPages search={search} field="customerCostsPage" path={`/customers/${id}`} anchor="customer-commercial-history" count={costs.count} label="cost records" />
      </section> : null}
    </CardContent>
  </Card>;
}
