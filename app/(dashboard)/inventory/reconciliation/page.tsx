import Link from "next/link";
import { z } from "zod";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/layout/page-header";
import { StockClosing } from "@/components/modules/fs-pending/stock-closing";

const quantity = z.union([z.number().finite(), z.string().regex(/^-?\d+(\.\d+)?$/)]);
const reconciliationSchema = z.object({ total: z.number().int().nonnegative(), unresolved: z.number().int().nonnegative(), page: z.number().int().positive(), scope: z.string(),
  rows: z.array(z.object({ id: z.string(), material_code: z.string(), material_name: z.string(), unit: z.string(), packaging_stock: quantity,
    inventory_stock: quantity.nullable(), inventory_unit: z.string().nullable(), reconciliation_status: z.enum(["matched", "missing_inventory", "ambiguous_mapping", "unit_mismatch", "balance_mismatch"]) })) });

export default async function PackagingReconciliationPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string }> }) {
  const context = await getSessionContext();
  if (!["owner", "admin", "inventory_manager", "factory_manager", "production_manager"].includes(context.role)) redirect("/dashboard");
  const p = await searchParams;
  const page = Math.min(100000, Math.max(1, Number.parseInt(p.page ?? "1", 10) || 1));
  const q = (p.q ?? "").slice(0, 100);
  const db = await createClient();
  const result = await db.rpc("get_packaging_reconciliation", { p_page: page, p_search: q });
  const parsed = reconciliationSchema.safeParse(result.data);
  const href = (value: number) => `?${new URLSearchParams({ page: String(value), q })}`;
  return <div className="space-y-5"><PageHeader title="Packaging reconciliation" description="Find differences between packing materials and central inventory before recording issues or returns." />
    <Link className="font-bold underline" href="/inventory/reconciliation/ledger">Review stock movement evidence</Link>
    <Link className="ml-4 font-bold underline" href="/inventory/billet-reconciliation">Reconcile billet lot identities</Link>
    <StockClosing />
    <form className="flex flex-wrap items-end gap-3"><label className="space-y-1"><span className="form-label">Material code or name</span><input className="form-input" name="q" defaultValue={q} maxLength={100} /></label><button className="rounded-xl border px-4 py-3 font-bold">Search</button></form>
    {result.error || !parsed.success ? <p role="alert" className="rounded-xl border border-red-200 p-4 text-red-800">Reconciliation is unavailable. Check the migration and connection, then retry. No balances have been assumed.</p> : <>
      <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">{parsed.data.scope} Reconcile differences with source documents and a reviewed physical count. No balance is corrected by this screen.</p>
      <p className="font-bold">{parsed.data.unresolved} unresolved of {parsed.data.total} materials matching this search</p>
      <div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table"><thead><tr><th>Material</th><th>Packing balance</th><th>Central balance</th><th>Reconciliation</th></tr></thead><tbody>{parsed.data.rows.map(row => <tr key={row.id}><td><Link className="font-bold underline" href={`/packaging/materials/${row.id}`}>{row.material_code}: {row.material_name}</Link></td><td>{row.packaging_stock} {row.unit}</td><td>{row.inventory_stock == null ? "Missing" : `${row.inventory_stock} ${row.inventory_unit}`}</td><td>{row.reconciliation_status.replace(/_/g, " ")}</td></tr>)}{!parsed.data.rows.length ? <tr><td colSpan={4}>No packaging materials match this search.</td></tr> : null}</tbody></table></div>
      <nav className="flex gap-4" aria-label="Reconciliation pages"><span>Page {page}</span>{page > 1 ? <Link href={href(page - 1)}>Previous</Link> : null}{page * 10 < parsed.data.total ? <Link href={href(page + 1)}>Next</Link> : null}</nav>
    </>}
  </div>;
}
