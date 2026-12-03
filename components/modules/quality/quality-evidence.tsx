import Link from "next/link";
import { z } from "zod";
import type { UserRole } from "@/types/app";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { entityLink } from "@/lib/entities/registry";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/utils/format";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";

const evidenceSchema = z.object({
  hold: z.enum(["sample_due", "sample_failed", "laboratory_hold"]).nullable(),
  total: z.number().int().nonnegative(),
  rows: z.array(z.object({
    id: z.string().uuid(), source_type: z.enum(["quality_inspection", "quality_sample", "lab_request"]), observed_at: z.string(),
    label: z.string(), outcome: z.string(), plan_id: z.string().uuid().nullable(), failed: z.number().int().nonnegative(),
  })),
});

const holds = {
  sample_due: "Required in-process samples are awaiting readings or review.",
  sample_failed: "A failed sample needs a passing linked retest.",
  laboratory_hold: "The laboratory evidence is awaiting release.",
};

export async function JobQualityEvidence({ jobId, role, page = 1, full = false }: { jobId: string; role: UserRole; page?: number; full?: boolean }) {
  const db = await createClient();
  const result = await db.rpc("get_job_quality_evidence", { p_job_id: jobId, p_page: page });
  const parsed = evidenceSchema.safeParse(result.data);
  const data = !result.error && parsed.success ? parsed.data : null;
  const href = `/production/${jobId}/quality`;

  return <section aria-label="Production quality evidence" className="space-y-3 rounded-2xl border bg-white p-4 sm:p-5">
    <h2 className="font-bold">Quality evidence</h2>
    {!data ? <p role="alert" className="text-sm text-amber-900">Quality evidence could not be loaded. Refresh to check the current holds.</p> : <>
      <p className={`text-sm ${data.hold ? "font-semibold text-amber-900" : "text-slate-600"}`}>
        {data.hold ? holds[data.hold] : "There are no outstanding in-process or laboratory holds for this job."}
      </p>
      {data.rows.length ? <ul className="divide-y text-sm">{data.rows.map((row) => {
        const link = entityLink(row.source_type, row.id);
        const canOpen = link && hasRouteAccess(link.href, role)
          && (role !== "factory_manager" || row.source_type !== "quality_inspection" || row.label === "Finished-stock inspection");
        return <li key={`${row.source_type}-${row.id}`} className="flex flex-wrap justify-between gap-2 py-2">
          {canOpen ? <Link className="font-semibold underline" href={link.href}>{row.label}</Link> : <span>{row.label}</span>}
          <span>{row.outcome.replaceAll("_", " ")}{row.failed ? ` · ${row.failed} out of limits` : ""} · {formatDate(row.observed_at)}</span>
        </li>;
      })}</ul> : <p className="text-sm text-slate-600">No inspection, sample or laboratory record is linked on this page.</p>}
      {!full && data.total > 10 ? <Link className="text-sm font-semibold underline" href={href}>View all quality evidence</Link> : null}
      {full && (page > 1 || data.total > 10) ? <nav className="flex flex-wrap items-center gap-4 text-sm" aria-label="Quality evidence pages">
        {page > 1 ? <Link className="underline" href={`${href}?page=${page - 1}`}>Previous</Link> : null}
        <span>Page {page} of {Math.max(1, Math.ceil(data.total / 10))}</span>
        {page * 10 < data.total ? <Link className="underline" href={`${href}?page=${page + 1}`}>Next</Link> : null}
      </nav> : null}
    </>}
  </section>;
}

export async function StockQualityHistory({ batchId, companyId, mayInspect }: { batchId: string; companyId: string; mayInspect: boolean }) {
  const db = await createClient();
  const { data, error } = await db.from("quality_inspections").select("id, status, inspector_name, updated_at, quantity_checked_kg")
    .eq("company_id", companyId).eq("profile_stock_batch_id", batchId).order("updated_at", { ascending: false }).order("id", { ascending: false }).limit(10);
  const pending = data?.find((row) => row.status === "pending");
  const newInspection = `/quality/new?stockBatch=${batchId}`;

  return <section className="space-y-3 rounded-2xl border bg-white p-4 sm:p-5" aria-label="Finished-stock quality history">
    <h2 className="font-bold">Finished-stock quality history</h2>
    {error ? <p role="alert" className="text-sm text-amber-900">Inspection history is unavailable for this batch.</p> : <>
      {data?.length ? <ul className="divide-y text-sm">{data.map((row) => <li key={row.id} className="flex flex-wrap justify-between gap-2 py-2">
        <Link className="font-semibold underline" href={`/quality/${row.id}`}>{row.status === "pending" ? "Pending inspection" : `${row.status.charAt(0).toUpperCase()}${row.status.slice(1)} inspection`}</Link>
        <span>{formatFixedDecimal(Number(row.quantity_checked_kg), 3)} kg · {row.inspector_name ?? "Inspector unavailable"} · {formatDate(row.updated_at)}</span>
      </li>)}</ul> : <p className="text-sm text-slate-600">No inspection is keyed to this batch.</p>}
      {mayInspect ? <Link className="inline-flex min-h-11 items-center text-sm font-semibold underline" href={pending ? `/quality/${pending.id}` : newInspection}>{pending ? "Continue pending inspection" : "Inspect this batch"}</Link> : null}
    </>}
  </section>;
}
