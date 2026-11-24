import Link from "next/link";
import type { ReactNode } from "react";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Card,CardHeader,CardContent } from "@/components/ui/card";
import { formatWeight } from "@/lib/utils/format";
import { can } from "@/lib/auth/permissions";
import { canExplainStock } from "@/lib/inventory/stock-balance";
import type { ProductionLineAllocation } from "@/lib/workflow/production-line-output";
import { dispatchBundleHref } from "@/lib/dispatches/manifest";

export async function JobLineEvidence({ jobId, orderId, allocations, children }: {
  jobId: string;
  orderId: string | null;
  allocations: ProductionLineAllocation[] | null;
  children?: ReactNode;
}) {
  const context = await getSessionContext();
  const db = await createClient();
  const canReadOrder = can(context.role, "read", "orders");
  const lines = new Map(allocations?.map(row => [row.order_item_id, row.label]));
  const [stock, packed] = await Promise.all([
    canExplainStock(context.role) ? db.from("profile_stock_batches").select("id, bundle_number, production_order_item_id")
      .eq("company_id", context.companyId).eq("production_job_id", jobId).order("created_at", { ascending: false }).range(0, 9) : null,
    can(context.role, "read", "dispatches") ? db.from("packing_list_items").select("id, bundle_number, order_item_id, dispatch_id, production_job_id")
      .eq("company_id", context.companyId).eq("source_kind", "production").eq("source_line_id", jobId)
      .order("created_at", { ascending: false }).range(0, 9) : null,
  ]);

  return <Card>
    <CardHeader><h2 className="section-title">Order-line allocation evidence</h2></CardHeader>
    <CardContent className="space-y-3">
      {allocations === null ? <p role="alert">Order-line allocation evidence could not be loaded.</p>
        : allocations.length ? <ul className="space-y-2">{allocations.map(row => <li key={row.order_item_id} className="break-words text-sm">
          {orderId && canReadOrder ? <Link className="font-bold underline" href={`/orders/${orderId}#line-${row.order_item_id}`}>{row.label}</Link> : row.label}
          {" · "}{formatWeight(row.planned_quantity_kg)} planned
          {row.actual_quantity_kg != null ? ` · ${formatWeight(row.actual_quantity_kg)} recorded across ${row.actual_pieces ?? 0} pieces` : null}
        </li>)}</ul> : <p role="status" className="text-amber-800">This job has no reconciled order-line key.</p>}
      {children}
      {(allocations?.length ?? 0) > 1 ? <p className="text-sm text-slate-600">Dispatch uses separately labelled bundles after the whole run clears quality and packaging. Surplus from a shared run requires a verified stock-lot allocation.</p> : null}
      {stock?.error ? <p role="alert">Stock batch attribution could not be loaded.</p> : stock?.data?.length ? <div>
        <h3 className="text-sm font-semibold">Recent stock batches from this job</h3>
        <ul className="space-y-1 text-sm">{stock.data.map(row => <li key={row.id} className="break-words">
          <Link className="underline" href={`/inventory/stock-balances/${row.id}`}>{row.bundle_number || "Stock batch"}</Link>
          {` · ${lines.get(row.production_order_item_id) ?? "Order line unresolved"}`}
        </li>)}</ul>
      </div> : null}
      {packed?.error ? <p role="alert">Packed bundle attribution could not be loaded.</p> : packed?.data?.length ? <div>
        <h3 className="text-sm font-semibold">Recent bundles packed directly from this job</h3>
        <ul className="space-y-1 text-sm">{packed.data.map(row => {
          const href = dispatchBundleHref(row.dispatch_id, row.id);
          return <li key={row.id} className="break-words">
            {href ? <Link className="underline" href={href}>{row.bundle_number}</Link> : row.bundle_number}
            {` · ${(row.production_job_id && lines.get(row.order_item_id)) || "Order line unresolved"}`}
          </li>;
        })}</ul>
      </div> : null}
      {["owner", "admin", "production_manager", "factory_manager"].includes(context.role)
        ? <Link className="text-sm font-bold underline" href="/production/source-lines">Review unresolved production source lines</Link> : null}
    </CardContent>
  </Card>;
}
