import Link from "next/link";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { entityLink } from "@/lib/entities/registry";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import { formatDate } from "@/lib/utils/format";
import { ReconciliationSignoff } from "./reconciliation-signoff";
import { OpeningCountReview, openingCountReviews } from "./opening-count-review";

const amount = z.object({ kg: z.coerce.number().finite(), pieces: z.coerce.number().int(), metres: z.coerce.number().finite() });
const state = {
  missing_account: "Ledger account missing",
  balance_mismatch: "Stock and ledger differ",
  observed_opening: "Observed opening needs a physical count",
  verified_opening: "Physical count verified",
  created_with_ledger: "Recorded from creation"
} as const;
const ledgerSchema = z.object({
  state: z.enum(["missing_account", "balance_mismatch", "observed_opening", "verified_opening", "created_with_ledger"]),
  projected: amount.optional(), ledger: amount.optional(), custody: z.string().optional(), location: z.string().nullable().optional(),
  opening_basis: z.string().nullable().optional(),
  verified_at: z.string().nullable().optional(), verified_by: z.string().nullable().optional(), latest_event_id: z.string().uuid().nullable().optional(),
  total: z.number().int().nonnegative(), moves: z.array(amount.extend({ id: z.string().uuid(), event_kind: z.string(), recorded_at: z.string(),
    source_type: z.string(), source_id: z.string().uuid(), actor_name: z.string().nullable(), location_label: z.string().nullable() }))
});

const quantity = (row: z.infer<typeof amount>) => `${formatFixedDecimal(row.kg, 3)} kg / ${row.pieces} pcs / ${formatFixedDecimal(row.metres, 3)} m`;

export async function StockCustodyLedger({ batchId, page, maySign }: { batchId: string; page: number; maySign: boolean }) {
  const db = await createClient();
  const [result, reviewResult] = await Promise.all([
    db.rpc("get_finished_stock_ledger", { p_batch: batchId, p_page: page }),
    db.rpc("get_opening_count_reviews", { p_kind: "finished", p_ids: [batchId] })
  ]);
  const parsed = ledgerSchema.safeParse(result.data);
  const data = !result.error && parsed.success ? parsed.data : null;
  const reviews = openingCountReviews.safeParse(reviewResult.data);
  const review = reviews.success ? reviews.data[0] : undefined;
  return <section id="custody" className="space-y-3 rounded-3xl border bg-white p-5" aria-label="Finished-stock ledger">
    <h2 className="font-bold">Finished-stock ledger</h2>
    {!data ? <p role="alert" className="text-sm text-amber-900">The custody ledger could not be loaded.</p> : <>
      <p className="text-sm font-semibold">{state[data.state]}</p>
      {data.projected && data.ledger ? <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div><dt>Current custody</dt><dd className="font-semibold">{data.location ?? "Location unrecorded"}</dd></div>
        <div><dt>Ledger balance</dt><dd className="font-semibold">{quantity(data.ledger)}</dd></div>
        {data.state === "balance_mismatch" ? <div><dt>Stock projection</dt><dd className="font-semibold">{quantity(data.projected)}</dd></div> : null}
      </dl> : null}
      {review ? <OpeningCountReview review={review} /> : data.verified_at ? <p className="text-sm">Signed {formatDate(data.verified_at)}{data.verified_by ? ` by ${data.verified_by}` : ""}.</p> : null}
      {maySign && (data.opening_basis === "observed_projection" || data.state === "observed_opening") && data.custody ?
        <ReconciliationSignoff kind="finished" id={batchId} latestEventId={data.latest_event_id ?? null} custody={data.custody} /> : null}
      {data.moves.length ? <div className="overflow-x-auto"><table className="industrial-table">
        <thead><tr><th>Movement</th><th>Custody</th><th>Quantity</th><th>Posted by</th></tr></thead>
        <tbody>{data.moves.map(row => {
          const source = entityLink(row.source_type, row.source_id);
          return <tr key={row.id}><td><p className="font-semibold capitalize">{row.event_kind.replaceAll("_", " ")}</p>
            {source && source.href.endsWith(row.source_id) ? <Link className="text-xs underline" href={source.href}>{source.label}</Link> : null}</td>
            <td>{row.location_label ?? "Location unrecorded"}</td><td className="whitespace-nowrap">{quantity(row)}</td>
            <td>{row.actor_name ?? "Recorded by workflow"}<p className="text-xs">{formatDate(row.recorded_at)}</p></td></tr>;
        })}</tbody>
      </table></div> : <p className="text-sm text-slate-600">{data.total ? "No movements on this page." : "No ledger movements recorded."}</p>}
      {data.total > 10 ? <nav className="flex gap-4 text-sm" aria-label="Stock movement pages">
        {page > 1 ? <Link href={`?ledgerPage=${page - 1}#custody`}>Previous</Link> : null}
        <span>Page {page}</span>
        {page * 10 < data.total ? <Link href={`?ledgerPage=${page + 1}#custody`}>Next</Link> : null}
      </nav> : null}
    </>}
  </section>;
}
