import { notFound, redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { SampleClient } from "@/components/modules/press/sampling-client";
import Link from "next/link";
import { SampleRetestForm } from "@/components/modules/quality/sample-retest-form";
import { createClient } from "@/lib/supabase/server";

export default async function QualitySamplePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "quality", "factory_manager", "production_manager", "production"].includes(context.role)) redirect("/dashboard");
  const db = await createClient();
  const sample = await db.from("qc_sample_requirements").select("id, status, retest_of, retest_reason")
    .eq("company_id", context.companyId).eq("id", id).maybeSingle();
  const canRetest = ["owner", "admin", "quality"].includes(context.role);
  const [failures, retest] = sample.data?.status === "recorded" && canRetest ? await Promise.all([
    db.from("qc_sample_results").select("id").eq("company_id", context.companyId).eq("requirement_id", id).eq("outcome", "fail").limit(1),
    db.from("qc_sample_requirements").select("id, status, qc_sample_results(outcome)").eq("company_id", context.companyId)
      .eq("retest_of", sample.data.retest_of ?? id).order("due_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle(),
  ]) : [null, null];
  const latest = retest?.data;
  const pendingRetest = latest && ["open", "missed"].includes(latest.status) ? latest : null;
  const latestResults: { outcome: string }[] = latest?.qc_sample_results ?? [];
  const passedRetest = latest?.status === "recorded" && latestResults.length > 0 && latestResults.every(result => result.outcome === "pass");
  return <div className="mx-auto max-w-3xl space-y-4">
    {sample.data?.retest_of ? <p className="rounded-xl border bg-white p-4 text-sm">Retest of <Link className="font-semibold underline" href={`/quality/samples/${sample.data.retest_of}`}>the original sample</Link>. {sample.data.retest_reason}</p> : null}
    <SampleClient id={id} />
    {sample.error || failures?.error || retest?.error ? <p role="alert" className="text-sm text-amber-900">Linked retest information could not be loaded. Refresh before starting a retest.</p> : null}
    {failures?.data?.length && !retest?.error ? latest && (pendingRetest || passedRetest)
      ? <Link className="font-semibold underline" href={`/quality/samples/${latest.id}`}>{passedRetest ? "Open the passing retest" : "Open the current retest"}</Link>
      : <SampleRetestForm key={id} sampleId={id} /> : null}
  </div>;
}
