import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { stockQuantity, stockReaders } from "@/lib/inventory/warehouse";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/utils/format";

const label = (value: string) => value.replaceAll("_", " ");
// Stock without a number falls back to its record id; show a short reference instead of the whole id.
const accountTitle = (value: string) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value) ? `Unnumbered stock ${value.slice(0, 8)}` : value;
const rows = z.array(z.object({
  id: z.string(), quantity: z.number(), pieces: z.number(), unit: z.string(), movement_type: z.string(), custody: z.string(),
  owner_type: z.string(), location_label: z.string().nullable(), source_type: z.string().nullable(), source_id: z.string().nullable(),
  note: z.string().nullable(), occurred_on: z.string(), actor: z.string().nullable(),
}));
const history = z.object({
  account: z.object({ label: z.string(), source_quantity: z.number(), ledger_quantity: z.number(), unit: z.string(), state: z.string() }),
  rows, next: z.string().nullable(), opening_evidence: z.object({ counted_quantity: z.number(), evidence: z.string(), reviewed_at: z.string() }).nullable(),
});

export default async function StockAccountPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ after?: string }>;
}) {
  const [context, route, query] = await Promise.all([getSessionContext(), params, searchParams]);
  if (context.dealerId || !stockReaders.includes(context.role)) redirect("/inventory");
  const id = z.string().guid().safeParse(route.id);
  if (!id.success) notFound();
  // The link carries the last row shown. A damaged one opens the newest movements.
  const after = typeof query.after === "string" && /^[A-Za-z0-9+/=]{20,300}$/.test(query.after) ? query.after : undefined;
  const client = await createClient();
  const result = await client.rpc("get_stock_moves_page", { p_kind: "account", p_id: id.data, p_after: after });
  if (!result.error && !result.data) notFound();
  const parsed = history.safeParse(result.data);
  return <div className="space-y-4">
    <PageHeader title={parsed.success ? accountTitle(parsed.data.account.label) : "Stock account"} backHref="/inventory/warehouse?view=ledger" backLabel="Stock ledger" density="compact" />
    {!parsed.success || result.error ? <p role="alert" className="rounded-xl bg-rose-50 p-4 text-sm font-semibold text-rose-900">The stock history is unavailable.</p> : <>
      <section className="grid gap-3 rounded-2xl border bg-white p-5 text-sm sm:grid-cols-3">
        <p>Ledger balance<b className="block text-xl">{stockQuantity(parsed.data.account.ledger_quantity, parsed.data.account.unit)}</b></p>
        <p>Source balance<b className="block text-xl">{stockQuantity(parsed.data.account.source_quantity, parsed.data.account.unit)}</b></p>
        <p>Reconciliation<b className="block capitalize">{label(parsed.data.account.state)}</b></p>
        {parsed.data.opening_evidence ? <p className="sm:col-span-3"><b>Opening count evidence</b> · {parsed.data.opening_evidence.evidence} · {formatDate(parsed.data.opening_evidence.reviewed_at)}</p> : null}
      </section>
      <section className="rounded-2xl border bg-white p-5"><h2 className="mb-3 text-lg font-bold">Posted movements</h2>
        {parsed.data.rows.length ? <ul className="divide-y">{parsed.data.rows.map(move => <li key={move.id} className="grid gap-2 py-3 text-sm sm:grid-cols-[1fr_1fr_2fr]">
          <div><b className="capitalize">{label(move.movement_type)}</b><p className="text-xs text-slate-600">{formatDate(move.occurred_on)}</p></div>
          <div><b>{move.quantity > 0 ? "+" : ""}{stockQuantity(move.quantity, move.unit)}</b><p className="text-xs text-slate-600">{move.pieces ? `${move.pieces} pcs · ` : ""}{move.owner_type} · {move.location_label ?? label(move.custody)}</p></div>
          <div><p>{move.actor ?? "Source process"}</p><p className="break-all text-xs text-slate-600">{move.source_type ? label(move.source_type) : "Recorded inventory"}{move.source_id ? ` · ${move.source_id}` : ""}</p>{move.note ? <p>{move.note}</p> : null}</div>
        </li>)}</ul> : <p className="text-sm text-slate-600">No movements have posted since this account’s opening.</p>}
      </section>
      <nav aria-label="Movement history" className="flex gap-4 text-sm font-semibold">{after ? <Link href="?">Newest movements</Link> : null}
        {parsed.data.next ? <Link href={`?after=${encodeURIComponent(parsed.data.next)}`}>Older movements</Link> : null}</nav>
    </>}
  </div>;
}
