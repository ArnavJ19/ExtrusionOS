import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { canExplainStock } from "@/lib/inventory/stock-balance";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/utils/format";
import { DetailRecordPages, detailPageRange, type DetailSearch } from "@/components/modules/shared/detail-record-pages";

export async function ProfileRelatedRecords({ profileId, profileCode, search = {} }: { profileId: string; profileCode: string; search?: DetailSearch }) {
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "profiles")) return null;
  const showStock = canExplainStock(context.role);
  const showQuality = can(context.role, "read", "quality");
  const showCustomers = can(context.role, "read", "orders") && can(context.role, "read", "customers");
  if (!showStock && !showQuality && !showCustomers) return null;
  const db = await createClient();
  const company = context.companyId;
  const stockPage = detailPageRange(search, "profileStockPage");
  const orderPage = detailPageRange(search, "profileOrdersPage");
  const path = `/profiles/${profileId}`;
  const [stock, quality, orderLines] = await Promise.all([
    showStock ? db.from("profile_stock_batches").select("id, bundle_number, location", { count: "exact" })
      .eq("company_id", company).eq("profile_id", profileId).order("created_at", { ascending: false }).order("id").range(stockPage.from, stockPage.to) : null,
    showQuality ? db.from("quality_inspections").select("id, batch_number, inspection_date, status")
      .eq("company_id", company).eq("profile_id", profileId).order("inspection_date", { ascending: false }).order("id").limit(10) : null,
    showCustomers ? db.from("order_items_authorized").select("id, order_id, item_description, section_number", { count: "exact" }).eq("company_id", company).eq("profile_id", profileId)
      .order("created_at", { ascending: false }).order("id").range(orderPage.from, orderPage.to) : null,
  ]);
  const orderIds = [...new Set((orderLines?.data ?? []).map(row => row.order_id))];
  const orders = orderIds.length ? await db.from("orders_authorized").select("id, order_number, customer_id")
    .eq("company_id", company).in("id", orderIds).is("deleted_at", null) : null;
  const customerIds = [...new Set((orders?.data ?? []).flatMap(row => row.customer_id ? [row.customer_id] : []))];
  const customers = customerIds.length ? await db.from("customers").select("id, customer_name, company_name")
    .eq("company_id", company).in("id", customerIds) : null;
  const visibleCustomers = new Map((customers?.data ?? []).map(row => [row.id, row.company_name || row.customer_name]));
  const visibleOrders = new Map((orders?.data ?? []).map(row => [row.id, row]));

  return <Card id="profile-related-records" className="scroll-mt-20">
    <CardHeader><h2 className="section-title">Stock, inspections and customers</h2></CardHeader>
    <CardContent className="grid gap-5 lg:grid-cols-3">
      {stock ? <section className="space-y-2">
        <h3 className="font-semibold">Recent stock batches</h3>
        {stock.error ? <p role="alert">Stock batches could not be loaded.</p> : !stock.data?.length ? <p className="text-sm">No linked stock batches.</p> :
          <ul className="divide-y text-sm">{stock.data.map(row => <li key={row.id} className="space-y-1 py-2">
            <Link className="break-words font-semibold underline" href={`/inventory/stock-balances/${row.id}`}>{row.bundle_number || "Stock batch"}</Link>
            <p>{row.location || "Location unavailable"}</p>
          </li>)}</ul>}
        <Link className="text-sm font-semibold underline" href={`/inventory/stock-balances?q=${encodeURIComponent(profileCode)}`}>Find batches in stock balances</Link>
        <DetailRecordPages search={search} field="profileStockPage" path={path} anchor="profile-related-records" count={stock.count} label="stock batches" />
      </section> : null}
      {quality ? <section className="space-y-2">
        <h3 className="font-semibold">Recent inspections</h3>
        {quality.error ? <p role="alert">Inspections could not be loaded.</p> : !quality.data?.length ? <p className="text-sm">No linked inspections.</p> :
          <ul className="divide-y text-sm">{quality.data.map(row => <li key={row.id} className="space-y-1 py-2">
            <div className="flex flex-wrap items-center gap-2"><Link className="font-semibold underline" href={`/quality/${row.id}`}>{row.batch_number || "Inspection"}</Link><Badge value={row.status} /></div>
            <p>{formatDate(row.inspection_date)}</p>
          </li>)}</ul>}
        <Link className="text-sm font-semibold underline" href={`/quality/database?profile_id=${profileId}`}>View all inspections</Link>
      </section> : null}
      {showCustomers ? <section className="space-y-2">
        <h3 className="font-semibold">Customer order lines</h3>
        {orderLines?.error || orders?.error || customers?.error ? <p role="alert">Customer orders could not be loaded.</p> : !orders?.data?.length ? <p className="text-sm">No visible linked orders on this page.</p> :
          <ul className="divide-y text-sm">{orderLines?.data?.map(row => {
            const order = visibleOrders.get(row.order_id);
            if (!order) return null;
            return <li key={row.id} className="space-y-1 py-2">
              {visibleCustomers.has(order.customer_id) ? <Link className="block font-semibold underline" href={`/customers/${order.customer_id}`}>{visibleCustomers.get(order.customer_id)}</Link> : null}
              <Link className="block underline" href={`/orders/${order.id}#line-${row.id}`}>{order.order_number} | {row.item_description || row.section_number || "Profile line"}</Link>
            </li>;
          })}</ul>}
        <DetailRecordPages search={search} field="profileOrdersPage" path={path} anchor="profile-related-records" count={orderLines?.count ?? null} label="order lines" />
      </section> : null}
    </CardContent>
  </Card>;
}
