import { redirect } from "next/navigation";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { DealerOrdersOverviewBoard, type DealerOrderOverviewRow } from "@/components/modules/dealer-orders-overview-board";
import { Card, CardContent } from "@/components/ui/card";
import { QueryErrorNotice } from "@/components/ui/query-error-notice";
import { can } from "@/lib/auth/permissions";
import { getSessionContext } from "@/lib/auth";
import { dealerOrderStages } from "@/lib/orders/dealer-order-stages";
import { createClient } from "@/lib/supabase/server";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";

const keyStages = new Set(["dealer_order_submitted", "accepted_by_factory", "production_scheduled", "in_production",
  "packed", "dispatched", "pending_dealer_count", "discrepancy_reported", "closed", "cancelled"]);

export default async function DealerOrdersPage() {
  const context = await getSessionContext();
  if (!can(context.role, "read", "dealer_orders")) redirect("/dashboard");

  const db = await createClient();
  const { today } = getBusinessDateBoundaries();
  const nativeCount = () => {
    const query = db.from("dealer_orders").select("id", { count: "exact", head: true }).eq("company_id", context.companyId);
    return context.dealerId ? query.eq("dealer_id", context.dealerId) : query;
  };
  const [board, delayed, clarification] = await Promise.all([
    db.from("dealer_order_board").select("id,kind,order_number,dealer_name,quote_number,board_status,priority,created_at,status_count")
      .eq("company_id", context.companyId),
    nativeCount().lt("factory_committed_date", today).not("status", "in", "(closed,cancelled,delivered_to_dealer,received_confirmed)"),
    nativeCount().not("clarification_required_at", "is", null).is("clarification_resolved_at", null),
  ]);

  const counts: Record<string, number> = {};
  const rows: DealerOrderOverviewRow[] = (board.data ?? []).map(row => {
    counts[row.board_status] = Number(row.status_count);
    return { id: row.id, order_number: row.order_number, priority: row.priority, status: row.board_status, created_at: row.created_at,
      dealer: row.dealer_name ?? "Dealer", href: row.kind === "native" ? `/dealer-orders/${row.id}` : `/dealer-orders/quote-orders/${row.id}`,
      source: row.kind === "native" ? "Dealer request" : row.quote_number ? `Quote ${row.quote_number}` : "Quote order" };
  });
  const statuses = dealerOrderStages.filter(status => keyStages.has(status) || counts[status] > 0);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const statusTotal = (...selected: string[]) => board.error ? null : selected.reduce((sum, status) => sum + (counts[status] ?? 0), 0);
  const errors = [
    ...(board.error ? ["Dealer orders could not be loaded. Refresh to retry."] : []),
    ...(delayed.error || clarification.error ? ["Some dealer exception totals are unavailable."] : []),
  ];
  return <div className="space-y-6">
    <PageHeader title="Dealer Orders" description="Follow dealer requests through factory acceptance, production, dispatch and receipt."
      actions={<div className="flex flex-wrap gap-2">
        {context.dealerId ? <Link href="/portal/dealer" className="rounded-xl border bg-white px-4 py-3 text-sm font-bold">Stock and schemes</Link> :
          ["owner", "admin", "sales_manager"].includes(context.role) && <Link href="/customers/service?tab=dealers" className="rounded-xl border bg-white px-4 py-3 text-sm font-bold">Dealer setup</Link>}
        {can(context.role, "create", "dealer_orders") ? <Link href="/dealer-orders/new" className="rounded-xl bg-neutral-950 px-4 py-3 text-sm font-bold text-white">Create order</Link> : null}
        <Link href="/dealer-orders/database" className="rounded-xl border bg-white px-4 py-3 text-sm font-bold">View database</Link>
      </div>} />
    <QueryErrorNotice messages={errors} />
    <div className="grid gap-4 md:grid-cols-4">
      <Metric label="Dealer orders" value={board.error ? null : total} />
      <Metric label="In production" value={statusTotal("in_production")} />
      <Metric label="Pending receipt" value={statusTotal("dispatched", "pending_dealer_count")} />
      <Metric label="Closed" value={statusTotal("closed")} />
    </div>
    <div className="grid gap-4 md:grid-cols-2">
      <Metric label="Past factory committed ETA" value={delayed.error ? null : delayed.count} />
      <Metric label="Needs dealer clarification" value={clarification.error ? null : clarification.count} />
    </div>
    {!board.error ? <DealerOrdersOverviewBoard statuses={statuses} records={rows} counts={counts} /> : null}
  </div>;
}

function Metric({ label, value }: { label: string; value: number | null }) {
  return <Card className="stat-tile"><CardContent><p className="text-xs font-black uppercase tracking-[0.14em] text-neutral-600">{label}</p>
    <p className="mt-2 text-2xl font-black text-neutral-950">{value ?? "Unavailable"}</p></CardContent></Card>;
}
