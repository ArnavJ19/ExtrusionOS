import Link from "next/link";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { dispatchBundleHref, indexPackedSources, manifestPageSize } from "@/lib/dispatches/manifest";
import { entityLink } from "@/lib/entities/registry";
import { createClient } from "@/lib/supabase/server";
import { formatWeight } from "@/lib/utils/format";

export async function InvoicePackingPanel({ invoiceId, page }: { invoiceId: string; page: number }) {
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "financials")) return null;
  const db = await createClient();
  const offset = (page - 1) * manifestPageSize;
  const [invoice, lines] = await Promise.all([
    db.from("invoices").select("order_id, dispatch_id").eq("company_id", context.companyId).eq("id", invoiceId).maybeSingle(),
    db.from("invoice_items").select("id, packing_list_item_id, packing_dispatch_id, quantity", { count: "exact" })
      .eq("company_id", context.companyId).eq("invoice_id", invoiceId).eq("line_kind", "goods")
      .order("created_at").order("id").range(offset, offset + manifestPageSize - 1),
  ]);
  if (!invoice.data && !invoice.error) return null;
  const orderId = invoice.data?.order_id;
  const dispatchId = invoice.data?.dispatch_id;
  const packIds = [...new Set((lines.data ?? []).flatMap(row => row.packing_list_item_id ? [row.packing_list_item_id] : []))];
  const canReadDispatch = can(context.role, "read", "dispatches");
  const [order, dispatch, bundles] = await Promise.all([
    orderId && can(context.role, "read", "orders") ? db.from("orders_authorized").select("id, order_number")
      .eq("company_id", context.companyId).eq("id", orderId).maybeSingle() : null,
    dispatchId && canReadDispatch ? db.from("dispatches").select("id, dispatch_number")
      .eq("company_id", context.companyId).eq("id", dispatchId).maybeSingle() : null,
    packIds.length && dispatchId && canReadDispatch ? db.from("packing_list_items").select("id, dispatch_id, bundle_number")
      .eq("company_id", context.companyId).eq("dispatch_id", dispatchId).in("id", packIds) : null,
  ]);
  const orderLink = entityLink("order", order?.data?.id);
  const dispatchLink = entityLink("dispatch", dispatch?.data?.id);
  const findPack = indexPackedSources(bundles?.data ?? []);
  const pageHref = (next: number) => `/invoices/${invoiceId}?packedPage=${next}#invoice-packed-sources`;
  return <Card id="invoice-packed-sources" className="scroll-mt-20">
    <CardHeader><h2 className="section-title">Packed source evidence</h2></CardHeader>
    <CardContent className="space-y-3">
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        {orderLink ? <Link className="font-semibold underline" href={orderLink.href}>Order {order?.data?.order_number}</Link> : null}
        {dispatchLink ? <Link className="font-semibold underline" href={`${dispatchLink.href}#physical-bundle-manifest`}>Dispatch {dispatch?.data?.dispatch_number}</Link> : null}
      </div>
      {invoice.error || lines.error || order?.error || dispatch?.error || bundles?.error ? <p role="alert">Some invoice source records could not be loaded.</p> : null}
      {!lines.error && !lines.data?.length ? <p className="text-sm">{page > 1 ? "No goods lines on this page." : "No goods lines recorded."}</p> : null}
      {lines.data?.length ? <ul className="space-y-2 text-sm">{lines.data.map(row => {
        const pack = findPack(row.packing_dispatch_id, row.packing_list_item_id);
        const href = pack && dispatchLink ? dispatchBundleHref(pack.dispatch_id, pack.id) : null;
        return <li key={row.id} className="break-words">
          {href ? <Link className="font-semibold underline" href={href}>Bundle {pack?.bundle_number}</Link>
            : <span className="text-amber-800">{row.packing_list_item_id ? "Packing record unavailable" : "Historical line needs packed-source reconciliation"}</span>}
          {" | "}{formatWeight(row.quantity)} billed
        </li>;
      })}</ul> : null}
      {page > 1 || offset + manifestPageSize < (lines.count ?? 0) ? <nav aria-label="Packed invoice line pages" className="flex flex-wrap items-center gap-4 text-sm">
        {page > 1 ? <Link className="font-semibold underline" href={pageHref(page - 1)}>Previous lines</Link> : null}
        <span>Page {page}</span>
        {offset + manifestPageSize < (lines.count ?? 0) ? <Link className="font-semibold underline" href={pageHref(page + 1)}>Next lines</Link> : null}
      </nav> : null}
    </CardContent>
  </Card>;
}
