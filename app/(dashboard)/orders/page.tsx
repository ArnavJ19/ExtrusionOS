import { ModuleOverviewClient } from "@/components/modules/operations/module-overview-client";
import { LiveRefresh } from "@/components/modules/intelligence/live";
import { OrdersDashboard } from "@/components/modules/dashboards/orders-dashboard";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { QueryErrorNotice } from "@/components/ui/query-error-notice";
import { redirect } from "next/navigation";
import { OrderToCashLinks } from "@/components/modules/home-work/module-workflows";
import { Suspense } from "react";
import { z } from "zod";

const breakdown = z.array(z.object({ status: z.string(), count: z.number() }));
const overviewSchema = z.object({
  active: z.number(), value: z.number(), delayed: z.number(), average_days: z.number(),
  high_priority: z.number(), below_minimum: z.number(), monthly: z.number(),
  value_bands: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]),
  stages: breakdown, priorities: breakdown,
  trend: z.array(z.object({ date: z.string().date(), value: z.number() })),
});

export default async function OrdersPage() {
  const context = await getSessionContext();
  if (!can(context.role, "read", "orders")) redirect("/dashboard");

  return (
    <div className="space-y-2">
      <ModuleOverviewClient moduleKey="orders" context={context} canCreate={can(context.role, "create", "orders")} canUpdate={can(context.role, "update", "orders")} hideMetricsAndCharts={true}>
        {/* FS-36: refresh this screen when its records change. */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!context.dealerId ? <OrderToCashLinks area="orders" role={context.role} /> : <span />}
          <LiveRefresh name="orders" tables={["orders"]} />
        </div>
        <Suspense fallback={<p role="status" className="rounded-xl border bg-white p-4 text-sm">Loading order overview...</p>}>
          <OrderOverview />
        </Suspense>
      </ModuleOverviewClient>
    </div>
  );
}

async function OrderOverview() {
  const { companyId, role } = await getSessionContext();
  const supabase = await createClient();
  const [summary, recent] = await Promise.all([
    supabase.rpc("get_order_overview", { p_today: getBusinessDateBoundaries().today }),
    supabase.from("orders_authorized")
      .select("id, order_number, order_value, order_date, current_stage, priority, manufacturing_weight_kg, customer_name, company_name")
      .eq("company_id", companyId).is("deleted_at", null).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(5),
  ]);
  const parsed = overviewSchema.safeParse(summary.data);
  if (summary.error || !parsed.success) return <QueryErrorNotice messages={["Order totals could not be loaded. Reload the overview to try again."]} />;
  const data = parsed.data;
  return <>
    <QueryErrorNotice messages={recent.error ? ["Recent orders could not be loaded."] : []} />
    <OrdersDashboard
      showOrderValues={["owner", "admin", "sales_manager", "sales", "accounts", "dealer_admin", "dealer_staff"].includes(role)}
      totalOrderValue={data.value} activeOrderCount={data.active} delayedCount={data.delayed} avgDaysToDispatch={data.average_days}
      highPriorityCount={data.high_priority} blockedFactoryCount={data.below_minimum}
      stageBreakdown={data.stages} priorityBreakdown={data.priorities.map(({ status, count }) => ({ priority: status, count }))}
      recentOrders={(recent.data ?? []).map((order) => ({ ...order, customers: { customer_name: order.customer_name, company_name: order.company_name } }))}
      monthlyCount={data.monthly} orderTrend={data.trend} valueBandCounts={data.value_bands}
    />
  </>;
}
