import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatWeight } from "@/lib/utils/format";

const quantity = z.union([z.number().finite(), z.string().regex(/^-?\d+(\.\d+)?$/)]);
const schema = z.object({ total: z.number().int().nonnegative(), scope: z.string(), rows: z.array(z.object({
  id: z.string().guid(), billet_code: z.string(), status: z.string(), current_quantity: quantity,
  ledger_balance: quantity.nullable(), observed_opening_quantity: quantity.nullable(), weight_basis: z.string(), state: z.string(),
  opening_count_kg: quantity.nullish(), opening_count_date: z.string().date().nullish()
})) });
export default async function BilletStockLedgerPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string; direction?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "inventory_manager", "factory_manager", "production_manager", "accounts"].includes(context.role)) redirect("/inventory");
  const query = await searchParams;
  const page = Math.min(100000, Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1));
  const q = (query.q ?? "").slice(0, 100);
  const direction = query.direction === "desc" ? "desc" : "asc";
  const db = await createClient();
  const result = await db.rpc("get_physical_billet_stock_reconciliation", { p_page: page, p_search: q, p_direction: direction });
  const parsed = schema.safeParse(result.data);
  const href = (next: number, order = direction) => `?${new URLSearchParams({ page: String(next), q, direction: order })}`;
  if (parsed.success && page > Math.max(1, Math.ceil(parsed.data.total / 10))) redirect(href(Math.max(1, Math.ceil(parsed.data.total / 10))));
  return <div className="space-y-5"><PageHeader title="Physical billet stock ledger" description="Trace receipts, issues, returns and weight corrections through the shared stock ledger." />
    <Link className="font-bold underline" href="/inventory/reconciliation/ledger">Central inventory ledger</Link>
    <form className="flex flex-wrap gap-3"><label><span className="form-label">Billet code</span><input className="form-input" name="q" defaultValue={q} maxLength={100} /></label><button className="rounded-xl border px-4 font-bold">Search</button></form>
    {result.error || !parsed.success ? <p role="alert">Billet ledger evidence could not be loaded. No quantity is assumed.</p> : <>
      <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">{parsed.data.scope}</p>
      <div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table min-w-[720px]"><thead><tr><th aria-sort={direction === "asc" ? "ascending" : "descending"}><Link href={href(1, direction === "asc" ? "desc" : "asc")}>Billet ({direction})</Link></th><th>Stores kg</th><th>Ledger kg</th><th>Weight evidence</th><th>State</th></tr></thead><tbody>
        {parsed.data.rows.map(row => <tr key={row.id}><td className="whitespace-nowrap"><Link className="font-bold underline" href={`/foundry/billets/${row.id}`}>{row.billet_code}</Link><p className="text-xs">{row.status}</p></td><td className="whitespace-nowrap">{formatWeight(row.current_quantity)}</td><td>{row.ledger_balance == null ? "Not captured" : formatWeight(row.ledger_balance)}</td><td>{row.weight_basis.replaceAll("_", " ")}
          {row.opening_count_kg != null && row.opening_count_date ? <p className="text-xs font-medium">Signed opening {formatWeight(row.opening_count_kg)} as of {formatDate(row.opening_count_date)}</p> : null}</td><td>{row.state.replaceAll("_", " ")}</td></tr>)}
        {!parsed.data.rows.length ? <tr><td colSpan={5}>No billets match this search.</td></tr> : null}
      </tbody></table></div><nav className="flex items-center gap-4 text-sm font-semibold" aria-label="Billet ledger pages"><span>Page {page}</span>{page > 1 ? <Link href={href(page - 1)}>Previous</Link> : null}{page * 10 < parsed.data.total ? <Link href={href(page + 1)}>Next</Link> : null}</nav>
    </>}
  </div>;
}
