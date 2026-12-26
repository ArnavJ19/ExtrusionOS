import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { SampleClient } from "@/components/modules/press/sampling-client";
import { SampleRetestForm } from "@/components/modules/quality/sample-retest-form";
import { QualityCard, QualityField } from "@/components/modules/quality/workstream-panels";
import { QualityMutationForm } from "@/components/modules/quality/workstream-form";
import { qualityDeciders, qualityInput } from "@/lib/quality/workstream";
import { RecordHistory } from "@/components/modules/shared/record-history";

export default async function QualitySamplePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "quality", "factory_manager", "production_manager", "production"].includes(context.role)) redirect("/dashboard");
  const db = await createClient();
  const sample = await db.from("qc_sample_requirements").select("id, status, retest_of, retest_reason")
    .eq("company_id", context.companyId).eq("id", id).maybeSingle();
  const canStartLinkedRetest = ["owner", "admin", "quality"].includes(context.role);
  const [failures, retest, failedResult] = await Promise.all([
    sample.data?.status === "recorded" && canStartLinkedRetest
      ? db.from("qc_sample_results").select("id").eq("company_id", context.companyId).eq("requirement_id", id).eq("outcome", "fail").limit(1) : null,
    sample.data?.status === "recorded" && canStartLinkedRetest
      ? db.from("qc_sample_requirements").select("id, status, qc_sample_results(outcome)").eq("company_id", context.companyId)
        .eq("retest_of", sample.data.retest_of ?? id).order("due_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle() : null,
    qualityDeciders.includes(context.role) ? db.rpc("get_failed_sample_readings", { p_id: id }) : null,
  ]);
  const failed = z.object({ id: z.string(), characteristic: z.string(), unit: z.string(),
    min: z.number().nullable(), max: z.number().nullable() }).array().safeParse(failedResult?.data);
  const latest = retest?.data;
  const pendingRetest = latest && ["open", "missed"].includes(latest.status) ? latest : null;
  const latestResults: { outcome: string }[] = latest?.qc_sample_results ?? [];
  const passedRetest = latest?.status === "recorded" && latestResults.length > 0 && latestResults.every(result => result.outcome === "pass");

  return <div className="mx-auto max-w-3xl space-y-4">
    {sample.data?.retest_of ? <p className="rounded-xl border bg-white p-4 text-sm">Retest of <Link className="font-semibold underline" href={`/quality/samples/${sample.data.retest_of}`}>the original sample</Link>. {sample.data.retest_reason}</p> : null}
    <SampleClient id={id} companyId={context.companyId} userId={context.userId} />
    {sample.error || failures?.error || retest?.error ? <p role="alert" className="text-sm text-amber-900">Linked retest information could not be loaded. Refresh before starting a retest.</p> : null}
    {failures?.data?.length && !retest?.error ? latest && (pendingRetest || passedRetest)
      ? <Link className="font-semibold underline" href={`/quality/samples/${latest.id}`}>{passedRetest ? "Open the passing retest" : "Open the current retest"}</Link>
      : <SampleRetestForm key={id} sampleId={id} /> : null}
    {failed.success && failed.data.length > 0 && <QualityCard title="Re-inspect failed sample characteristics">
      <QualityMutationForm operation="sample.retest" label="Record passing retest" ids={{ id }}>
        {failed.data.map(item => <QualityField key={item.id} label={item.characteristic}>
          {item.unit === "visual" ? <select name={`item:${item.id}`} className={qualityInput} required>
            <option value="">Select result</option><option value="true">Pass</option><option value="false">Fail</option>
          </select> : <input name={`item:${item.id}`} className={qualityInput} placeholder={item.unit}
            type="number" step="any" min={item.min ?? undefined} max={item.max ?? undefined} required />}
        </QualityField>)}
        <QualityField label="Retest report reference"><input name="evidence" className={qualityInput} required minLength={8} /></QualityField>
      </QualityMutationForm>
    </QualityCard>}
    <RecordHistory type="quality_sample" id={id} />
  </div>;
}
