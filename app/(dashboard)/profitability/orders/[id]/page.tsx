import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { entityLink } from "@/lib/entities/registry";
import { createClient } from "@/lib/supabase/server";
import { formatCurrency } from "@/lib/utils/format";

export default async function OrderProfitability({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ page?: string }>;
}) {
  const context = await getSessionContext();
  if (!hasRouteAccess("/profitability", context.role)) redirect("/dashboard");
  const parsed = z.string().guid().safeParse((await params).id);
  if (!parsed.success) notFound();
  const id = parsed.data;
  const page = Math.min(10000, Math.max(1, Number.parseInt((await searchParams).page ?? "1", 10) || 1));
  const supabase = await createClient();
  const [order, costs] = await Promise.all([
    supabase.from("orders_authorized").select("order_number").eq("company_id", context.companyId).eq("id", id).maybeSingle(),
    supabase.from("order_cost_breakdown").select("id,month_key,profile_name,revenue,total_cost,gross_margin", { count: "exact" })
      .eq("company_id", context.companyId).eq("order_id", id).order("month_key", { ascending: false }).order("id").range((page - 1) * 10, page * 10 - 1),
  ]);
  if (order.error || costs.error) throw new Error("Could not load order profitability.");
  if (!order.data) notFound();
  const pages = Math.max(1, Math.ceil((costs.count ?? 0) / 10));
  const href = (number: number) => `/profitability/orders/${id}?page=${number}`;
  if (page > pages) redirect(href(pages));
  return <div className="space-y-5">
    <PageHeader title={`Profitability for ${order.data.order_number}`} backHref={entityLink("order", id)!.href} backLabel="Back to order"
      actions={<Link className="inline-flex min-h-11 items-center underline" href="/profitability">All profitability reports</Link>} />
    {costs.data?.length ? <div className="overflow-x-auto rounded-2xl border bg-white">
      <table className="industrial-table"><caption className="sr-only">Recorded costs and margins for this order</caption>
        <thead><tr>{["Period", "Profile", "Revenue", "Cost", "Gross margin"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{costs.data.map(row => <tr key={row.id}><td>{row.month_key}</td><td>{row.profile_name ?? "Not captured"}</td><td>{formatCurrency(row.revenue)}</td><td>{row.total_cost == null ? "Unknown" : formatCurrency(row.total_cost)}</td><td>{row.gross_margin == null ? "Unknown" : formatCurrency(row.gross_margin)}</td></tr>)}</tbody>
      </table>
    </div> : <EmptyState title="No costs recorded for this order" description="Open the order to review its production and billing transactions." />}
    {pages > 1 ? <nav aria-label="Cost record pages" className="flex items-center gap-4">
      {page > 1 ? <Link href={href(page - 1)} className="py-3 underline">Previous</Link> : null}<span>Page {page} of {pages}</span>
      {page < pages ? <Link href={href(page + 1)} className="py-3 underline">Next</Link> : null}
    </nav> : null}
  </div>;
}
