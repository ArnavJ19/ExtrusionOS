import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/utils/format";

const uuid = z.string().guid();
const ledgerSchema = z.object({
  item_code: z.string(),
  item_name: z.string(),
  account_captured: z.boolean(),
  total: z.number().int().nonnegative(),
  rows: z.array(z.object({
    id: uuid,
    occurred_on: z.string(),
    quantity: z.string().regex(/^-?\d+(\.\d+)?$/),
    unit: z.string(),
    movement_type: z.string(),
    source_type: z.string().nullable(),
    source_id: uuid.nullable(),
    source_movement_id: uuid.nullable()
  }))
});

export default async function StockLedgerEntriesPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "inventory_manager", "factory_manager", "production_manager", "accounts"].includes(context.role)) {
    redirect("/inventory");
  }
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!uuid.safeParse(id).success) notFound();
  const page = Math.min(100000, Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1));
  const db = await createClient();
  const result = await db.rpc("get_stock_ledger_entries", { p_item: id, p_page: page });
  if (!result.error && result.data === null) notFound();
  const parsed = ledgerSchema.safeParse(result.data);
  const data = parsed.success && !result.error ? parsed.data : null;
  const lastPage = Math.max(1, Math.ceil((data?.total ?? 0) / 10));
  if (data && page > lastPage) redirect(`?page=${lastPage}`);

  return <div className="space-y-5">
    <PageHeader title={data ? `${data.item_code} stock movements` : "Stock movements"} description={data?.item_name} />
    <Link className="font-bold underline" href="/inventory/reconciliation/ledger">Back to stock reconciliation</Link>
    {!data ? <p role="alert">Stock movement evidence could not be loaded. Refresh to retry.</p> : <>
      {data.rows.length ? <div className="overflow-x-auto rounded-2xl border bg-white">
        <table className="industrial-table"><thead><tr><th scope="col">Date</th><th scope="col">Movement</th><th scope="col">Quantity</th><th scope="col">Source reference</th></tr></thead>
          <tbody>{data.rows.map(row => <tr key={row.id}>
            <td>{formatDate(row.occurred_on)}</td><td>{row.movement_type.replaceAll("_", " ")}</td>
            <td className="whitespace-nowrap tabular-nums">{row.quantity} {row.unit}</td>
            <td className="break-all">{row.source_type?.replaceAll("_", " ") ?? "Movement"}<p className="text-xs">{row.source_id ?? row.source_movement_id ?? row.id}</p></td>
          </tr>)}</tbody>
        </table>
      </div> : <p role="status">{data.account_captured ? "No movements are recorded for this item." : "The ledger begins with the first recorded movement."}</p>}
      <nav aria-label="Stock movement pages" className="flex gap-4">
        {page > 1 ? <Link href={`?page=${page - 1}`}>Previous</Link> : null}
        <span>Page {page} of {lastPage}</span>
        {page < lastPage ? <Link href={`?page=${page + 1}`}>Next</Link> : null}
      </nav>
    </>}
  </div>;
}
