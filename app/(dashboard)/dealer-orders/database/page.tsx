import Link from "next/link";
import { redirect } from "next/navigation";
import { DataPageLayout } from "@/components/data/data-page-layout";
import { DealerOrderRegister, type DealerOrderRegisterRow } from "@/components/modules/dealer-orders/dealer-order-register";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { dealerOrderStages } from "@/lib/orders/dealer-order-stages";

type Filters = { page?: string; search?: string; status?: string; sort?: string; direction?: string };

const pageSize = 10;
export default async function DealerOrdersDatabasePage({ searchParams }: { searchParams: Promise<Filters> }) {
  const context = await getSessionContext();
  if (!can(context.role, "read", "dealer_orders")) redirect("/dashboard");
  const filters = await searchParams;
  const search = typeof filters.search === "string" ? filters.search.slice(0, 80).replace(/[^\p{L}\p{N}\s/\-@]/gu, " ").trim() : "";
  const status = typeof filters.status === "string" && dealerOrderStages.includes(filters.status) ? filters.status : "";
  const sort = filters.sort === "order_number" ? "order_number" : "created_at";
  const direction = filters.direction === "asc" ? "asc" : "desc";
  const page = Math.min(100000, Math.max(1, Number.parseInt(filters.page ?? "1", 10) || 1));
  const href = (next: number) => "/dealer-orders/database?" + new URLSearchParams({ search, status, sort, direction, page: String(next) });

  const supabase = await createClient();
  const request = supabase.from("dealer_order_register").select("id,kind,order_number,dealer_name,customer_name,quote_number,status,priority,order_value,expected_on,linked_quote", { count: "exact" })
    .eq("company_id", context.companyId).order(sort, { ascending: direction === "asc" }).order("id")
    .range((page - 1) * pageSize, page * pageSize - 1);
  if (search) request.or("order_number.ilike.*" + search + "*,dealer_name.ilike.*" + search + "*,customer_name.ilike.*" + search + "*");
  if (status) request.eq("board_status", status);
  const { data, count, error } = await request;
  if (error) throw new Error("Could not load the dealer order register.");
  const pages = Math.max(1, Math.ceil((count ?? 0) / pageSize));
  if (page > pages) redirect(href(pages));

  return <DataPageLayout title="Dealer Order Database" description="Search manual and quote-converted dealer orders." backHref="/dealer-orders" backLabel="Back to dealer orders"
    actions={can(context.role, "create", "dealer_orders") ? <Link href="/dealer-orders/new" className="rounded-xl bg-neutral-950 px-4 py-3 text-sm font-semibold text-white">Create dealer order</Link> : undefined}>
    <form className="grid gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_auto]" method="get">
      <label className="text-sm font-semibold">Search<input name="search" maxLength={80} defaultValue={search} className="form-input mt-1" /></label>
      <label className="text-sm font-semibold">Status<select name="status" className="form-input mt-1" defaultValue={status}>
        <option value="">All statuses</option>{dealerOrderStages.map(value => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
      </select></label>
      <label className="text-sm font-semibold">Sort by<select name="sort" className="form-input mt-1" defaultValue={sort}>
        <option value="created_at">Date created</option><option value="order_number">Order number</option>
      </select></label>
      <label className="text-sm font-semibold">Direction<select name="direction" className="form-input mt-1" defaultValue={direction}>
        <option value="desc">Descending</option><option value="asc">Ascending</option>
      </select></label>
      <button type="submit" className="min-h-11 self-end rounded-xl bg-neutral-950 px-4 text-sm font-bold text-white">Apply filters</button>
    </form>
    <DealerOrderRegister rows={(data ?? []) as DealerOrderRegisterRow[]} page={page} views={!context.dealerId} />
    <nav aria-label="Dealer order pages" className="flex flex-wrap items-center gap-4 border-t p-4 text-sm font-semibold">
      {page > 1 ? <Link href={href(page - 1)} className="py-3 underline">Previous</Link> : null}
      <span>Page {page} of {pages} · {count ?? 0} records</span>
      {page < pages ? <Link href={href(page + 1)} className="py-3 underline">Next</Link> : null}
    </nav>
  </DataPageLayout>;
}
