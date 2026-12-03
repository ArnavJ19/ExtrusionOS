import Link from "next/link";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const reasons = {
  missing_production_link: "No producing job is keyed to this bundle.",
  missing_consumed_billet: "The producing job has no keyed consumed billet issue.",
  missing_heat_evidence: "At least one consumed billet lacks approved heat chemistry or a linked supplier certificate.",
};

const traceSchema = z.object({
  total: z.number().int().nonnegative(), traced: z.number().int().nonnegative(), percent: z.number().min(0).max(100).nullable(),
  rows: z.array(z.object({ bundle_id: z.string().uuid(), bundle_number: z.string(), trace_state: z.enum([
    "missing_production_link", "missing_consumed_billet", "missing_heat_evidence",
  ]) })),
});

export async function DispatchHeatTrace({ dispatchId, page }: { dispatchId: string; page: number }) {
  const db = await createClient();
  const result = await db.rpc("get_dispatch_heat_trace", { p_dispatch_id: dispatchId, p_page: page });
  const parsed = traceSchema.safeParse(result.data);
  const data = !result.error && parsed.success ? parsed.data : null;
  const pageHref = (next: number) => `/dispatches/${dispatchId}?tracePage=${next}#heat-trace`;

  return <section id="heat-trace" className="space-y-3 rounded-2xl border bg-white p-4 sm:p-5" aria-label="Dispatch heat trace">
    <h2 className="font-bold">Bundle-to-heat trace</h2>
    {!data ? <p role="alert" className="text-sm text-amber-900">Trace coverage could not be loaded. Refresh to retry.</p>
      : data.percent === null ? <p className="text-sm text-slate-600">This dispatch has no recorded bundles to score.</p> : <>
        <p className="text-sm"><strong>{data.percent}%</strong> · {data.traced} of {data.total} bundles trace by key to approved cast chemistry or a linked supplier certificate for all their recorded consumed billets.</p>
        {data.rows.length ? <ul className="divide-y text-sm">{data.rows.map(row => <li key={row.bundle_id} className="flex flex-wrap justify-between gap-2 py-2">
          <Link className="font-semibold underline" href={`/dispatches/${dispatchId}?bundle=${row.bundle_id}`}>{row.bundle_number}</Link><span>{reasons[row.trace_state]}</span>
        </li>)}</ul> : null}
        {page > 1 || data.total - data.traced > 10 ? <nav className="flex flex-wrap gap-4 text-sm" aria-label="Unresolved trace pages">
          {page > 1 ? <Link className="underline" href={pageHref(page - 1)}>Previous</Link> : null}
          <span>Page {page} of {Math.max(1, Math.ceil((data.total - data.traced) / 10))}</span>
          {page * 10 < data.total - data.traced ? <Link className="underline" href={pageHref(page + 1)}>Next</Link> : null}
        </nav> : null}
      </>}
  </section>;
}
