import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

const issues = {
  missing_source_line: "No order line recorded",
  source_order_mismatch: "Recorded source differs from the job order",
  invalid_order_line: "Order line does not match the order and profile",
  missing_projection: "Recorded order line is missing from the allocation",
  quantity_mismatch: "Allocation quantity differs from the job plan"
} as const;
const schema = z.object({ total: z.number().int().nonnegative(), rows: z.array(z.object({
  id: z.string().guid(), job_number: z.string(), order_id: z.string().guid().nullable(), source_line_id: z.string().guid().nullable(),
  status: z.string(), issue: z.enum(["missing_source_line", "source_order_mismatch", "invalid_order_line", "missing_projection", "quantity_mismatch"])
})) });
export default async function ProductionSourceLinesPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string; direction?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "production_manager", "factory_manager"].includes(context.role)) redirect("/production");
  const query = await searchParams;
  const page = Math.min(100000, Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1));
  const q = (query.q ?? "").slice(0, 100);
  const direction = query.direction === "desc" ? "desc" : "asc";
  const db = await createClient();
  const result = await db.rpc("get_production_line_link_health", { p_page: page, p_search: q, p_direction: direction });
  const parsed = schema.safeParse(result.data);
  const href = (next: number, order = direction) => `?${new URLSearchParams({ page: String(next), q, direction: order })}`;
  if (parsed.success && page > Math.max(1, Math.ceil(parsed.data.total / 10))) redirect(href(Math.max(1, Math.ceil(parsed.data.total / 10))));
  return <div className="space-y-5"><PageHeader title="Unresolved production source lines" description="Review jobs without a reconciled order-line key. No source is inferred from a profile name or quantity." />
    <Link className="font-bold underline" href="/production">Production overview</Link>
    <form className="flex flex-wrap gap-3"><label><span className="form-label">Job number</span><input className="form-input" name="q" defaultValue={q} maxLength={100} /></label><button className="rounded-xl border px-4 font-bold">Search</button></form>
    <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">Review the actual order and source evidence before changing a historical link. Shared jobs are checked against the sum of their allocations. Jobs with physical or inspection history retain their original source.</p>
    {result.error || !parsed.success ? <p role="alert">Source-line health could not be loaded. No reconciliation result is assumed.</p> : <>
      <div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table"><thead><tr><th aria-sort={direction === "asc" ? "ascending" : "descending"}><Link href={href(1, direction === "asc" ? "desc" : "asc")}>Job ({direction})</Link></th><th>Status</th><th>Order</th><th>Source issue</th></tr></thead><tbody>
        {parsed.data.rows.map(row => <tr key={row.id}><td><Link className="font-bold underline" href={`/production/${row.id}`}>{row.job_number}</Link></td><td>{row.status.replaceAll("_", " ")}</td><td>{row.order_id ? <Link className="font-bold underline" href={`/orders/${row.order_id}`}>Review order</Link> : "No order"}</td><td>{issues[row.issue]}{row.source_line_id ? <p className="break-all text-xs">{row.source_line_id}</p> : null}</td></tr>)}
        {!parsed.data.rows.length ? <tr><td colSpan={4}>All matching jobs have a reconciled order-line key.</td></tr> : null}
      </tbody></table></div><nav className="flex gap-4" aria-label="Production source pages"><span>Page {page}</span>{page > 1 ? <Link href={href(page - 1)}>Previous</Link> : null}{page * 10 < parsed.data.total ? <Link href={href(page + 1)}>Next</Link> : null}</nav>
    </>}
  </div>;
}
