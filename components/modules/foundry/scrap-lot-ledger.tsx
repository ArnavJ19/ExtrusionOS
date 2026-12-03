import Link from "next/link";
import { z } from "zod";
import { MetalEvidenceForm } from "@/components/modules/production/metal-evidence-form";
import { entityLink } from "@/lib/entities/registry";
import { createClient } from "@/lib/supabase/server";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import { formatDate } from "@/lib/utils/format";

const ledger = z.object({ opening_kg: z.number().nullable(), opening_basis: z.string().nullable(), projected_kg: z.number(),
  ledger_kg: z.number().nullable(), total: z.number().int().nonnegative(), rows: z.array(z.object({ id: z.string().uuid(), quantity: z.number(),
    source_type: z.string(), source_id: z.string().uuid(), movement_type: z.string(), recorded_at: z.string(), actor_name: z.string().nullable(),
    destination_reference: z.string().nullable() })) });
const weight = (value: number) => `${formatFixedDecimal(value, 3)} kg`;

export async function ScrapLotLedger({ id, page, mayWithdraw }: { id: string; page: number; mayWithdraw: boolean }) {
  const result = await (await createClient()).rpc("get_scrap_lot_ledger", { p_lot: id, p_page: page });
  const parsed = ledger.safeParse(result.data);
  const data = !result.error && parsed.success ? parsed.data : null;
  return <section id="scrap-ledger" className="space-y-3 rounded-2xl border bg-white p-4">
    <h2 className="font-bold">Scrap lot ledger</h2>
    {!data ? <p role="alert" className="text-sm">The scrap ledger is unavailable.</p> : <>
      {data.ledger_kg === null ? <p role="alert" className="text-sm">Ledger account missing.</p>
        : <p className="text-sm">Ledger balance <strong>{weight(data.ledger_kg)}</strong>. Lot availability {weight(data.projected_kg)}.</p>}
      {data.opening_basis === "observed_projection" && data.opening_kg !== null ? <p className="text-sm">Observed opening {weight(data.opening_kg)}.</p> : null}
      {data.ledger_kg !== null && data.ledger_kg !== data.projected_kg ? <p role="alert" className="text-sm text-amber-900">The ledger and lot availability differ.</p> : null}
      {mayWithdraw && data.projected_kg > 0 && data.ledger_kg === data.projected_kg ? <MetalEvidenceForm kind="withdrawal" lot={id} remaining={data.projected_kg} /> : null}
      {data.rows.length ? <div className="overflow-x-auto"><table className="industrial-table"><thead><tr>
        <th scope="col">Movement</th><th scope="col">Kg</th><th scope="col">Source</th><th scope="col">Posted by</th>
      </tr></thead><tbody>{data.rows.map(row => {
        const source = entityLink(row.source_type, row.source_id);
        return <tr key={row.id}><th scope="row" className="capitalize">{row.movement_type.replaceAll("_", " ")}</th>
          <td>{weight(row.quantity)}</td><td>{row.destination_reference ?? (source ? <Link className="underline" href={source.href}>{source.label}</Link> : row.source_id)}</td>
          <td>{row.actor_name ?? "Recorded by workflow"}<p className="text-xs">{formatDate(row.recorded_at)}</p></td></tr>;
      })}</tbody></table></div> : <p className="text-sm">{data.total ? "No movements on this page." : "No movements recorded."}</p>}
      {data.total > 10 ? <nav aria-label="Scrap movements" className="flex gap-4 text-sm">
        {page > 1 ? <Link href={`?page=${page - 1}#scrap-ledger`}>Previous</Link> : null}<span>Page {page}</span>
        {page * 10 < data.total ? <Link href={`?page=${page + 1}#scrap-ledger`}>Next</Link> : null}
      </nav> : null}
    </>}
  </section>;
}
