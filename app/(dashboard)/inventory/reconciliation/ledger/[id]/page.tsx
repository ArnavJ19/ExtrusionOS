import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/utils/format";
import { stockQuantity } from "@/lib/inventory/warehouse";

const uuid = z.string().guid();
const ledgerSchema = z.object({
  item_code: z.string(),
  item_name: z.string(),
  account_captured: z.boolean(),
  next: z.string().nullable(),
  rows: z.array(z.object({
    id: uuid,
    occurred_on: z.string(),
    quantity: z.number(),
    unit: z.string(),
    movement_type: z.string(),
    source_type: z.string().nullable(),
    source_id: uuid.nullable(),
    source_movement_id: uuid.nullable()
  }))
});

export default async function StockLedgerEntriesPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ after?: string }>;
}) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "inventory_manager", "factory_manager", "production_manager", "accounts"].includes(context.role)) {
    redirect("/inventory");
  }
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!uuid.safeParse(id).success) notFound();
  // The link carries the last row shown. A damaged one opens the newest movements.
  const after = typeof query.after === "string" && /^[A-Za-z0-9+/=]{20,300}$/.test(query.after) ? query.after : undefined;
  const db = await createClient();
  const result = await db.rpc("get_stock_moves_page", { p_kind: "item", p_id: id, p_after: after });
  if (!result.error && result.data === null) notFound();
  const parsed = ledgerSchema.safeParse(result.data);
  const data = parsed.success && !result.error ? parsed.data : null;

  return <div className="space-y-5">
    <PageHeader title={data ? `${data.item_code} stock movements` : "Stock movements"} description={data?.item_name} />
    <Link className="font-bold underline" href="/inventory/reconciliation/ledger">Back to stock reconciliation</Link>
    {!data ? <p role="alert">Stock movement evidence could not be loaded. Refresh to retry.</p> : <>
      {data.rows.length ? <div className="overflow-x-auto rounded-2xl border bg-white">
        <table className="industrial-table"><thead><tr><th scope="col">Date</th><th scope="col">Movement</th><th scope="col">Quantity</th><th scope="col">Source reference</th></tr></thead>
          <tbody>{data.rows.map(row => <tr key={row.id}>
            <td>{formatDate(row.occurred_on)}</td><td>{row.movement_type.replaceAll("_", " ")}</td>
            <td className="whitespace-nowrap tabular-nums">{stockQuantity(row.quantity, row.unit)}</td>
            <td className="break-all">{row.source_type?.replaceAll("_", " ") ?? "Movement"}<p className="text-xs">{row.source_id ?? row.source_movement_id ?? row.id}</p></td>
          </tr>)}</tbody>
        </table>
      </div> : <p role="status">{data.account_captured ? "No movements are recorded for this item." : "The ledger begins with the first recorded movement."}</p>}
      <nav aria-label="Stock movement pages" className="flex gap-4">
        {after ? <Link href="?">Newest movements</Link> : null}
        {data.next ? <Link href={`?after=${encodeURIComponent(data.next)}`}>Older movements</Link> : null}
      </nav>
    </>}
  </div>;
}
