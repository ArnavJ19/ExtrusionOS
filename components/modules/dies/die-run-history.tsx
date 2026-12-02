import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { productionPerformance, summarizeLinkedBilletInput } from "@/lib/calculations/production-performance";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatPercent, formatWeight } from "@/lib/utils/format";
import { DetailRecordPages, detailPageRange, type DetailSearch } from "@/components/modules/shared/detail-record-pages";

export async function DieRunHistory({ dieId, search = {} }: { dieId: string; search?: DetailSearch }) {
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "dies")) return null;
  const showRecovery = can(context.role, "read", "production") && can(context.role, "read", "foundry");
  const showQuality = can(context.role, "read", "quality");
  if (!showRecovery && !showQuality) return null;
  const db = await createClient();
  const company = context.companyId;
  const runPage = detailPageRange(search, "dieRunsPage");
  const inspectionPage = detailPageRange(search, "dieExceptionsPage");
  const path = `/dies/${dieId}`;
  const [jobs, inspections] = await Promise.all([
    showRecovery ? db.from("production_jobs").select("id, job_number, actual_quantity_kg, completed_at", { count: "exact" })
      .eq("company_id", company).eq("die_id", dieId).eq("status", "completed")
      .order("completed_at", { ascending: false, nullsFirst: false }).order("id").range(runPage.from, runPage.to) : null,
    showQuality ? db.from("quality_inspections").select("id, batch_number, status, inspection_date, job:production_jobs!quality_inspections_production_job_id_fkey!inner(company_id, die_id)", { count: "exact" })
      .eq("company_id", company).eq("job.company_id", company).eq("job.die_id", dieId).in("status", ["rejected", "rework"])
      .order("inspection_date", { ascending: false }).order("id").range(inspectionPage.from, inspectionPage.to) : null,
  ]);
  const jobIds = (jobs?.data ?? []).map(row => row.id);
  const billets = jobIds.length ? await db.from("foundry_billets").select("production_job_id, status, measured_weight_kg, weight_kg", { count: "exact" })
    .eq("company_id", company).in("production_job_id", jobIds).in("status", ["issued", "consumed"]).limit(500) : null;
  const completeInputs = billets && !billets.error && billets.count === billets.data?.length ? billets.data : null;

  return <Card id="die-run-history" className="scroll-mt-20">
    <CardHeader><h2 className="section-title">Recent die runs and quality exceptions</h2></CardHeader>
    <CardContent className="grid gap-5 lg:grid-cols-2">
      {jobs ? <section className="space-y-2">
        <h3 className="font-semibold">Recovery by completed run</h3>
        {jobs.error ? <p role="alert">Completed runs could not be loaded.</p> : !jobs.data?.length ? <p className="text-sm">No completed runs on this page.</p> :
          <ul className="divide-y text-sm">{jobs.data.map(job => {
            const input = summarizeLinkedBilletInput((completeInputs ?? []).filter(row => row.production_job_id === job.id));
            const recovery = productionPerformance({ inputKg: input.count && !input.missingWeightCount ? input.inputKg : null,
              goodOutputKg: job.actual_quantity_kg }).recoveryPercent;
            return <li key={job.id} className="space-y-1 py-2">
              <Link className="font-semibold underline" href={`/production/${job.id}`}>{job.job_number}</Link>
              <p>{formatDate(job.completed_at)} | {formatWeight(job.actual_quantity_kg)} output | {recovery == null ? "Recovery unavailable" : `${formatPercent(recovery)} recovery`}</p>
            </li>;
          })}</ul>}
        <DetailRecordPages search={search} field="dieRunsPage" path={path} anchor="die-run-history" count={jobs.count} label="runs" />
      </section> : null}
      {inspections ? <section className="space-y-2">
        <h3 className="font-semibold">Rejection and rework inspections</h3>
        {inspections.error ? <p role="alert">Quality exceptions could not be loaded.</p> : !inspections.data?.length ? <p className="text-sm">No rejection or rework inspections on this page.</p> :
          <ul className="divide-y text-sm">{inspections.data.map(row => <li key={row.id} className="space-y-1 py-2">
            <div className="flex flex-wrap items-center gap-2"><Link className="font-semibold underline" href={`/quality/${row.id}`}>{row.batch_number || "Inspection"}</Link><Badge value={row.status} /></div>
            <p>{formatDate(row.inspection_date)}</p>
          </li>)}</ul>}
        <DetailRecordPages search={search} field="dieExceptionsPage" path={path} anchor="die-run-history" count={inspections.count} label="inspections" />
      </section> : null}
    </CardContent>
  </Card>;
}
