import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import { metalReviewRoles, metalTraceSchema } from "@/lib/workflow/metal-materials";
import { heatRecallConfirmRoles } from "@/lib/workflow/heat-recall";

const issues: Record<string, string> = {
  missing_bundle_link: "Invoice line has no manifest bundle link",
  missing_order_line: "Bundle has no exact order line",
  missing_production_link: "Bundle has no production link",
  missing_stock_origin: "A finished-stock source is unresolved",
  missing_finishing_receipt: "Bundle has no finishing receipt link",
  missing_consumed_billet: "Consumed billet evidence is incomplete",
  missing_heat_evidence: "A source heat has no approved chemistry or supplier certificate"
};

export default async function MetalTracePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const context = await getSessionContext();
  if (context.dealerId || !metalReviewRoles.includes(context.role)) redirect("/dashboard");
  const input = await searchParams;
  const kind = input.kind === "invoice" ? "invoice" : "heat";
  const q = typeof input.q === "string" ? input.q.trim().slice(0, 100) : "";
  const page = Math.min(100000, Math.max(1, Number.parseInt(input.page ?? "1", 10) || 1));
  const result = q ? await (await createClient()).rpc("get_metal_trace", { p_kind: kind, p_reference: q, p_page: page }) : null;
  const parsed = metalTraceSchema.safeParse(result?.data);
  const data = !result?.error && parsed.success ? parsed.data : null;
  const href = (next: number) => `?${new URLSearchParams({ kind, q, page: String(next) })}`;

  return <div className="space-y-5">
    <PageHeader title="Metal trace" description="Follow a cast heat to affected bundles and invoices, or trace an invoice back to its material sources." />
    <Link className="text-sm font-semibold underline" href="/production/metal-balance">Open metal balance</Link>
    <form className="grid items-end gap-3 rounded-xl border bg-white p-4 text-sm sm:grid-cols-[1fr_2fr_auto]">
      <label>Trace from<select name="kind" defaultValue={kind} className="form-input"><option value="heat">Foundry heat</option><option value="invoice">Invoice</option></select></label>
      <label>Record number or ID<input required name="q" defaultValue={q} maxLength={100} className="form-input" /></label>
      <button className="rounded-xl border px-4 py-2 font-semibold">Trace material</button>
    </form>
    {result && !data ? <p role="alert" className="text-sm">{result.error?.code === "P0002" ? "No single company record matches that reference." : "The trace could not be loaded."}</p> : null}
    {data ? <>
      <h2 className="font-bold">{data.label ?? q} <span className="text-sm font-normal">{data.total} trace records</span></h2>
      <p className="text-sm text-slate-600">All consumed inputs are listed for a shared press run because its billets can contribute to multiple bundles.</p>
      {data.rows.map(row => <article key={row.invoice_line_id ?? row.bundle_id ?? row.production_job_id} className="space-y-3 rounded-xl border bg-white p-4 text-sm">
        <h3 className="font-bold">{row.bundle_number ? `Bundle ${row.bundle_number}` : row.invoice_line_id ? "Invoice goods line" : "Press run"}
          {row.net_weight_kg != null ? ` / ${formatFixedDecimal(row.net_weight_kg, 3)} kg` : ""}</h3>
        <div className="flex flex-wrap gap-3">
          {row.order_id ? <Link className="underline" href={`/orders/${row.order_id}`}>Order{row.section_number ? ` line ${row.section_number}` : ""}</Link> : null}
          {row.finishing_job_id ? <Link className="underline" href={`/production/finishing/${row.finishing_job_id}`}>Finishing receipt</Link> : null}
          {row.profile_stock_batch_id ? <Link className="underline" href={`/inventory/stock-balances/${row.profile_stock_batch_id}`}>Stock batch</Link> : null}
          {row.dispatch_id ? <Link className="underline" href={`/dispatches/${row.dispatch_id}`}>{row.dispatch_number ?? "Dispatch"}</Link> : row.prepared ? <span>Prepared for dispatch</span> : null}
          {row.invoice_id ? <Link className="underline" href={`/invoices/${row.invoice_id}`}>{row.invoice_number ?? "Invoice"}</Link> : null}
          {kind === "heat" && row.invoice_id && !row.issues.length && heatRecallConfirmRoles.includes(context.role)
            && row.jobs.some(job => job.trace_state === "traced" && job.sources.some(source => source.heat_id === data.id))
            ? <Link className="font-semibold underline" href={"/foundry/" + data.id + "/recall?invoice=" + row.invoice_id}>Review for heat recall</Link> : null}
        </div>
        {row.issues.length ? <ul className="list-disc space-y-1 pl-5 text-amber-900">{row.issues.map(issue => <li key={issue}>{issues[issue] ?? issue.replaceAll("_", " ")}</li>)}</ul> : null}
        {row.jobs.map(job => <section key={job.id} className="space-y-2 border-t pt-2">
          <Link className="font-semibold underline" href={`/production/${job.id}`}>{job.label ?? "Press job"}</Link>
          {job.trace_state !== "traced" ? <p className="text-amber-900">{issues[job.trace_state] ?? job.trace_state.replaceAll("_", " ")}</p> : null}
          {job.sources.length ? <ul className="space-y-1">{job.sources.map(source => <li key={source.billet_id} className="flex flex-wrap gap-x-3 gap-y-1">
            {source.consumed ? <Link className="underline" href={`/foundry/billets/${source.billet_id}`}>Billet {source.billet_id.slice(-8)}</Link> : <span>Unresolved billet issue</span>}
            {source.heat_id ? <Link className="underline" href={`/foundry/${source.heat_id}`}>{source.heat_label ?? "Foundry heat"}</Link> : source.supplier_lot_id ?
              <Link className="underline" href={`/foundry/outsourced-billets/${source.supplier_lot_id}`}>{source.heat_label ?? "Supplier lot"}</Link> : null}
            {source.issued_kg != null ? <span>{formatFixedDecimal(source.issued_kg, 3)} kg issued</span> : null}
            {source.heat_evidence ? <span>Heat evidence recorded</span> : null}
          </li>)}</ul> : null}
        </section>)}
      </article>)}
      {!data.rows.length ? <p role="status" className="text-sm">{data.total ? "No records on this page." : "No keyed production or invoice goods lines were found."}</p> : null}
      <nav className="flex gap-4 text-sm" aria-label="Metal trace pages">
        {page > 1 ? <Link href={href(page - 1)}>Previous</Link> : null}<span>Page {page}</span>
        {page * 10 < data.total ? <Link href={href(page + 1)}>Next</Link> : null}
      </nav>
    </> : null}
  </div>;
}
