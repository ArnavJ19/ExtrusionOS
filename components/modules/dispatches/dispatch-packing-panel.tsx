import Link from "next/link";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { manifestPageSize } from "@/lib/dispatches/manifest";
import { entityLink } from "@/lib/entities/registry";
import { canExplainStock } from "@/lib/inventory/stock-balance";
import { loadBilletSourceEvidence } from "@/lib/production/billet-source-evidence";
import { createClient } from "@/lib/supabase/server";
import { formatWeight } from "@/lib/utils/format";

export async function DispatchPackingPanel({ dispatchId, page, selectedBundle, reservationPage }: {
  dispatchId: string; page: number; selectedBundle: unknown; reservationPage: number;
}) {
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "dispatches")) return null;
  const requestedBundle = selectedBundle !== undefined;
  const bundleId = z.string().guid().safeParse(selectedBundle).data;
  const supabase = await createClient();
  const query = supabase
    .from("packing_list_items")
    .select("id, bundle_number, number_of_pieces, gross_weight_kg, tare_weight_kg, net_weight_kg, source_kind, reservation_id, profile_stock_batch_id, aluminium_profiles(profile_code, profile_name), stock_batch:profile_stock_batches(bundle_number, location, production_job_id)", { count: "exact" })
    .eq("company_id", context.companyId)
    .eq("dispatch_id", dispatchId)
    .order("bundle_number", { ascending: true }).order("id");
  const offset = (page - 1) * manifestPageSize;
  const [manifest, dispatch] = await Promise.all([
    requestedBundle ? bundleId ? query.eq("id", bundleId).limit(1) : { data: [], count: 0, error: null }
      : query.range(offset, offset + manifestPageSize - 1),
    supabase.from("dispatches").select("total_weight_kg, total_tare_weight_kg")
      .eq("company_id", context.companyId).eq("id", dispatchId).maybeSingle(),
  ]);
  const { data, count, error } = manifest;

  const rows = data ?? [];
  const showJobs = can(context.role, "read", "production") && hasRouteAccess("/production", context.role);
  const lineage = showJobs && rows.length ? await supabase.from("dispatch_manifest_lineage_authorized")
    .select("id, production_job_id, order_item_id").eq("company_id", context.companyId)
    .eq("dispatch_id", dispatchId).in("id", rows.map(row => row.id))
    .overrideTypes<{ id: string; production_job_id: string | null; order_item_id: string | null }[], { merge: false }>() : null;
  const lineageByBundle = new Map((lineage?.data ?? []).map(source => [source.id, source]));
  const manifestRows = rows.map(row => {
    const batch = Array.isArray(row.stock_batch) ? row.stock_batch[0] : row.stock_batch;
    const profile = Array.isArray(row.aluminium_profiles) ? row.aluminium_profiles[0] : row.aluminium_profiles;
    const line = lineageByBundle.get(row.id);
    return { ...row, batch, profile, line, producingJob: line?.production_job_id ?? batch?.production_job_id };
  });
  const jobIds = [...new Set(manifestRows.flatMap(row => row.producingJob ? [row.producingJob] : []))];
  const jobs = showJobs && jobIds.length ? await supabase.from("production_jobs")
    .select("id, job_number, order_id").eq("company_id", context.companyId).in("id", jobIds) : null;
  const visibleJobs = new Map((jobs?.data ?? []).map(job => [job.id, job]));
  const showInputs = can(context.role, "read", "foundry") && hasRouteAccess("/foundry", context.role);
  const billetResult = visibleJobs.size && showInputs ? await supabase.from("foundry_billets")
    .select("production_job_id, foundry_batch_id, outsourced_batch_id", { count: "exact" })
    .eq("company_id", context.companyId).in("production_job_id", [...visibleJobs.keys()])
    .in("status", ["issued", "consumed"]).order("id").limit(200) : null;
  const billetEvidence = billetResult?.data?.length ? await loadBilletSourceEvidence(supabase, context.companyId, billetResult.data) : null;
  const manifestHref = (nextPage = 1) => `/dispatches/${dispatchId}?manifestPage=${nextPage}&reservationPage=${reservationPage}#physical-bundle-manifest`;
  return (
    <Card id="physical-bundle-manifest" className="scroll-mt-20 border-slate-200 shadow-sm">
      <CardHeader><div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title">Physical Bundle Manifest</h2>
        {requestedBundle ? <Link href={manifestHref()} className="text-sm font-semibold underline">View full manifest</Link> : null}
      </div></CardHeader>
      <CardContent className="space-y-4">
        {dispatch.data && !requestedBundle ? <p className="text-sm text-slate-600">
          {count ?? "Unknown number of"} bundles | {formatWeight(dispatch.data.total_tare_weight_kg)} recorded tare | {formatWeight(dispatch.data.total_weight_kg)} recorded net
        </p> : null}
        {error ? <p role="alert">Bundle records could not be loaded.</p> : !rows.length ? <p className="text-sm text-slate-600">
          {requestedBundle ? "This bundle is unavailable in the dispatch." : page > 1 ? "No bundles on this page." : "No physical bundles recorded."}
        </p> : null}
        {lineage?.error || jobs?.error || billetResult?.error || billetEvidence?.unavailable ? <p role="alert" className="text-sm">Some production sources could not be loaded.</p> : null}
        {billetResult?.count && billetResult.count > 200 ? <p className="text-sm">Showing the first 200 issued billet records. Open the producing job to review its inputs.</p> : null}
        {rows.length ? <div className="overflow-x-auto rounded-2xl border border-slate-200">
          <table className="industrial-table min-w-[980px]">
            <thead><tr><th>Bundle</th><th>Profile</th><th>Source</th><th>Stock Batch</th><th className="text-right">Pieces</th><th className="text-right">Gross</th><th className="text-right">Tare</th><th className="text-right">Net</th></tr></thead>
            <tbody>{manifestRows.map(row => {
              const job = visibleJobs.get(row.producingJob);
              const inputs = job ? billetEvidence?.byJob.get(job.id) : null;
              const source = job ? entityLink("production_job", job.id) : null;
              const order = job && row.line?.production_job_id && row.line.order_item_id && can(context.role, "read", "orders") ? entityLink("order", job.order_id) : null;
              return <tr key={row.id}>
                <td className="font-black text-slate-950">{row.bundle_number}</td>
                <td>{row.profile?.profile_code ?? "Profile"}<p className="text-xs font-semibold text-slate-500">{row.profile?.profile_name ?? ""}</p></td>
                <td><Badge value={row.source_kind ?? "legacy"} />
                  {row.reservation_id ? <p className="mt-1 text-xs font-semibold text-slate-500">Reservation linked</p> : null}
                  {source && job ? <Link className="mt-1 block text-sm font-semibold underline" href={source.href}>{job.job_number}</Link> : null}
                  {order ? <Link className="block text-xs underline" href={`${order.href}#line-${row.line?.order_item_id}`}>Source order line</Link> : null}
                  {inputs?.links.size ? <ul className="mt-2 space-y-1 text-xs" aria-label="Inputs to the producing press run">
                    {[...inputs.links.values()].map(link => <li key={link.href}><Link className="underline" href={link.href}>{link.label}</Link></li>)}
                  </ul> : null}
                  {inputs?.unresolved ? <p className="mt-1 text-xs text-amber-800">Some press-run inputs need source reconciliation.</p> : null}
                </td>
                <td>{row.batch && row.profile_stock_batch_id && canExplainStock(context.role)
                  ? <Link className="underline" href={`/inventory/stock-balances/${row.profile_stock_batch_id}`}>{row.batch.bundle_number ?? "Stock batch"}</Link>
                  : row.batch?.bundle_number ?? "-"}<p className="text-xs font-semibold text-slate-500">{row.batch?.location ?? ""}</p></td>
                <td className="text-right font-semibold tabular-nums">{Number(row.number_of_pieces ?? 0).toLocaleString("en-IN")}</td>
                <td className="text-right font-semibold tabular-nums">{formatWeight(row.gross_weight_kg)}</td>
                <td className="text-right font-semibold tabular-nums">{formatWeight(row.tare_weight_kg)}</td>
                <td className="text-right font-black tabular-nums text-slate-950">{formatWeight(row.net_weight_kg)}</td>
              </tr>;
            })}</tbody>
          </table>
        </div> : null}
        {!requestedBundle && (page > 1 || offset + manifestPageSize < (count ?? 0)) ? <nav aria-label="Bundle manifest pages" className="flex flex-wrap items-center gap-4 text-sm">
          {page > 1 ? <Link className="font-semibold underline" href={manifestHref(page - 1)}>Previous bundles</Link> : null}
          <span>Page {page}</span>
          {offset + manifestPageSize < (count ?? 0) ? <Link className="font-semibold underline" href={manifestHref(page + 1)}>Next bundles</Link> : null}
        </nav> : null}
      </CardContent>
    </Card>
  );
}
