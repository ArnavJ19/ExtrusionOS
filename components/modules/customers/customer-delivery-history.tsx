import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatWeight } from "@/lib/utils/format";
import { labelize } from "@/types/app";
import { DetailRecordPages, detailPageRange, type DetailSearch } from "@/components/modules/shared/detail-record-pages";

export async function CustomerDeliveryHistory({ customerId, search = {} }: { customerId: string; search?: DetailSearch }) {
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "customers")) return null;
  const canReadDispatch = can(context.role, "read", "dispatches");
  const canReadTickets = ["owner", "admin", "sales_manager", "sales"].includes(context.role);
  if (!canReadDispatch && !canReadTickets) return null;
  const db = await createClient();
  const deliveryPage = detailPageRange(search, "deliveriesPage");
  const ticketPage = detailPageRange(search, "supportPage");
  const path = `/customers/${customerId}`;
  const [dispatches, tickets] = await Promise.all([
    canReadDispatch ? db.from("dispatches").select("id, dispatch_number, dispatch_date, delivery_status, total_weight_kg, order:orders!inner(customer_id, company_id)", { count: "exact" })
      .eq("company_id", context.companyId).eq("order.company_id", context.companyId).eq("order.customer_id", customerId)
      .order("dispatch_date", { ascending: false }).order("id").range(deliveryPage.from, deliveryPage.to) : null,
    canReadTickets ? db.from("support_tickets").select("id, ticket_number, issue_type, status, created_at", { count: "exact" })
      .eq("company_id", context.companyId).eq("customer_id", customerId)
      .order("created_at", { ascending: false }).order("id").range(ticketPage.from, ticketPage.to) : null,
  ]);
  return <div id="customer-delivery-history" className="scroll-mt-20 grid gap-4 lg:grid-cols-2">
    {dispatches ? <Card>
      <CardHeader><h2 className="section-title">Recent dispatches</h2></CardHeader>
      <CardContent>
        {dispatches.error ? <p role="alert">Dispatch history could not be loaded.</p> : !dispatches.data?.length ? <p className="text-sm">No linked dispatches on this page.</p> :
          <ul className="divide-y text-sm">{dispatches.data.map(row => <li key={row.id} className="space-y-1 py-2">
            <div className="flex flex-wrap items-center gap-2"><Link className="font-semibold underline" href={`/dispatches/${row.id}`}>{row.dispatch_number}</Link><Badge value={row.delivery_status ?? "unknown"} /></div>
            <p>{formatDate(row.dispatch_date)} | {formatWeight(row.total_weight_kg)}</p>
          </li>)}</ul>}
        <DetailRecordPages search={search} field="deliveriesPage" path={path} anchor="customer-delivery-history" count={dispatches.count} label="dispatches" />
      </CardContent>
    </Card> : null}
    {tickets ? <Card>
      <CardHeader><h2 className="section-title">Recent customer support tickets</h2></CardHeader>
      <CardContent>
        {tickets.error ? <p role="alert">Support tickets could not be loaded.</p> : !tickets.data?.length ? <p className="text-sm">No linked tickets on this page.</p> :
          <ul className="divide-y text-sm">{tickets.data.map(row => <li key={row.id} className="space-y-1 py-2">
            <div className="flex flex-wrap items-center gap-2"><span className="font-semibold">{row.ticket_number}</span><Badge value={row.status ?? "unknown"} /></div>
            <p>{labelize(row.issue_type)} | {formatDate(row.created_at)}</p>
          </li>)}</ul>}
        <DetailRecordPages search={search} field="supportPage" path={path} anchor="customer-delivery-history" count={tickets.count} label="tickets" />
      </CardContent>
    </Card> : null}
  </div>;
}
