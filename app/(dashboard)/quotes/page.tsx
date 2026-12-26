import { ModuleOverviewClient } from "@/components/modules/operations/module-overview-client";
import Link from "next/link";
import { QuoteValidityQueue } from "@/components/modules/order-to-cash/quotes-alerts";
import { OrderToCashLinks } from "@/components/modules/home-work/module-workflows";
import { canReadRates } from "@/lib/workflow/costing-rates";
import { QuotesDashboard } from "@/components/modules/dashboards/quotes-dashboard";
import { getSessionContext } from "@/lib/auth";
import { customerIdentities } from "@/lib/data/record-reads";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { QueryErrorNotice } from "@/components/ui/query-error-notice";
import { addBusinessDays, getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { redirect } from "next/navigation";

export default async function QuotesPage() {
  const context = await getSessionContext();
  if (!can(context.role, "read", "quotes")) redirect("/dashboard");

  const supabase = await createClient();
  const cid = context.companyId;
  const { monthStart, today } = getBusinessDateBoundaries();
  const sevenDays = addBusinessDays(today, 7);

  const [allQuotes, recentQuotes, monthlyQuotes, expiringQuotes, pendingApproval, salesQuery] = await Promise.all([
    supabase.from("quotes_authorized").select("id, status, grand_total", { count: "exact" }).eq("company_id", cid),
    supabase.from("quotes_authorized").select("id, customer_id, quote_number, grand_total, quote_date, valid_until, status").eq("company_id", cid).order("quote_date", { ascending: false }).limit(5),
    supabase.from("quotes_authorized").select("id, grand_total", { count: "exact" }).eq("company_id", cid).gte("quote_date", monthStart),
    supabase.from("quotes_authorized").select("id", { count: "exact", head: true }).eq("company_id", cid).in("status", ["approved_for_sending", "sent", "customer_approved"]).lte("valid_until", sevenDays).gte("valid_until", today),
    supabase.from("quotes_authorized").select("id", { count: "exact", head: true }).eq("company_id", cid).in("status", ["internal_review", "approved_for_sending"]),
    supabase.from("orders_authorized").select("order_value, order_date").eq("company_id", cid).not("quote_id", "is", null).neq("current_stage", "cancelled"),
  ]);

  const recentCustomerIds = [...new Set((recentQuotes.data ?? []).map((quote: any) => quote.customer_id).filter(Boolean))];
  const customersResult = recentCustomerIds.length
    ? await customerIdentities(supabase, cid).in("id", recentCustomerIds)
    : { data: [], error: null };
  const customerById = new Map((customersResult.data ?? []).map((customer: any) => [customer.id, customer]));
  const recentQuoteRows = (recentQuotes.data ?? []).map((quote: any) => ({
    ...quote,
    customers: customerById.get(quote.customer_id) ?? null
  }));
  const queryErrors = [allQuotes.error, recentQuotes.error, monthlyQuotes.error, expiringQuotes.error, pendingApproval.error, salesQuery.error, customersResult.error].filter(Boolean).map((error) => error?.message ?? "Quote data could not be loaded.");

  const rows = allQuotes.data ?? [];
  const activeStatuses = ["draft", "internal_review", "approved_for_sending", "sent", "customer_approved"];
  const activeQuotes = rows.filter((r: any) => activeStatuses.includes(r.status));
  const convertedQuotes = rows.filter((r: any) => r.status === "converted_to_order");
  const totalPipelineValue = activeQuotes.reduce((sum: number, r: any) => sum + Number(r.grand_total ?? 0), 0);

  // Build status breakdown
  const statusMap: Record<string, number> = {};
  for (const r of rows) { const s = (r as any).status ?? "draft"; statusMap[s] = (statusMap[s] ?? 0) + 1; }
  const statusBreakdown = Object.entries(statusMap).map(([status, count]) => ({ status, count }));

  const salesHistory = (salesQuery.data ?? []).map((o: any) => ({
    date: o.order_date,
    value: Number(o.order_value ?? 0)
  }));

  const allQuotesData = rows.map((q: any) => ({
    status: q.status,
    grand_total: Number(q.grand_total ?? 0)
  }));

  return (
    <div className="space-y-2">
      <ModuleOverviewClient moduleKey="quotes" context={context} canCreate={can(context.role, "create", "quotes")} canUpdate={can(context.role, "update", "quotes")} hideHeaderActions={true} hideMetricsAndCharts={true}>
        <QueryErrorNotice messages={queryErrors} />
        {!context.dealerId ? <OrderToCashLinks area="quotes" role={context.role} /> : null}
        {!context.dealerId && ["owner", "admin", "sales_manager", "sales"].includes(context.role) ? <QuoteValidityQueue /> : null}
        {!context.dealerId && canReadRates(context.role) ? (
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {["owner", "admin", "sales_manager"].includes(context.role) ? <Link href="/quotes/outcomes" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold">Quotation outcomes</Link> : null}
            {["owner", "admin"].includes(context.role) ? <Link href="/quotes/counter-sales" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold">Counter sales</Link> : null}
            <Link href="/quotes/rates" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold">Costing rates</Link>
          </div>
        ) : null}
        <QuotesDashboard
          canCreate={can(context.role, "create", "quotes")}
          showQuoteValues={["owner", "admin", "sales_manager", "sales", "accounts", "dealer_admin", "dealer_staff"].includes(context.role)}
          totalPipelineValue={totalPipelineValue}
          activeQuoteCount={activeQuotes.length}
          convertedCount={convertedQuotes.length}
          totalQuoteCount={rows.length}
          expiringCount={expiringQuotes.count ?? 0}
          pendingApprovalCount={pendingApproval.count ?? 0}
          statusBreakdown={statusBreakdown}
          recentQuotes={recentQuoteRows as any}
          monthlyCount={monthlyQuotes.count ?? 0}
          salesHistory={salesHistory}
          allQuotes={allQuotesData}
        />
      </ModuleOverviewClient>
    </div>
  );
}
