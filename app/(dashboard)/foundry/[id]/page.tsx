import { RecordDetailClient } from "@/components/modules/operations/record-detail-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ErpControlPanel } from "@/components/modules/erp-control-panel";
import { foundryBatchControls } from "@/lib/workflow/erp-control-panels";
import { getApprovedAlloySpecificationAction } from "@/lib/actions/fs-foundation";
import { ChemistryResultForm } from "@/components/modules/quality/chemistry-result-form";
import { BilletLaboratoryPanel } from "@/components/modules/foundry/billet-laboratory-panel";
import type { DetailSearch } from "@/components/modules/shared/detail-record-pages";
import { Suspense } from "react";
import Link from "next/link";
import { heatRecallRoles } from "@/lib/workflow/heat-recall";

export default async function FoundryBatchDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<DetailSearch> }) {
  const { id } = await params;
  const context = await getSessionContext();
  if (!can(context.role, "read", "foundry")) redirect("/dashboard");
  const supabase = await createClient();
  const controls = await foundryBatchControls(supabase, context, id);
  const { data: batch } = await supabase.from("foundry_batches").select("alloy, status").eq("company_id", context.companyId).eq("id", id).maybeSingle();
  const specification = batch ? await getApprovedAlloySpecificationAction(String(batch.alloy ?? "")) : null;
  return <div className="space-y-6">
    <RecordDetailClient moduleKey="foundry" context={context} recordId={id} canEdit={can(context.role, "update", "foundry")} />
    {batch && !context.dealerId ? <Link href={`/production/metal-trace?kind=heat&q=${id}`} className="inline-block text-sm font-semibold underline">Trace bundles and invoices from this heat</Link> : null}
    {batch && !context.dealerId && heatRecallRoles.includes(context.role) ?
      <Link href={"/foundry/" + id + "/recall"} className="block text-sm font-semibold underline">Open heat recall and NCR</Link> : null}
    <ErpControlPanel title="Cast result and chemistry release" actions={controls} />
    {["owner", "admin", "quality", "factory_manager", "production_manager"].includes(context.role) && batch && !["planned", "cancelled"].includes(batch.status) ? <section className="space-y-4 rounded-2xl border bg-white p-5">
      <h2 className="text-lg font-bold">Measured chemistry</h2>
      {specification?.success && specification.specification ? <ChemistryResultForm key={specification.specification.id} batchId={id} specification={specification.specification} /> : <p role="alert" className="text-sm text-amber-800">{specification && !specification.success ? specification.error : "No approved alloy specification is available. Quality must approve the applicable standard before a heat can be released."}</p>}
      <Link className="font-bold text-orange" href="/quality/alloy-specifications">View approved specifications</Link>
    </section> : null}
    <Suspense fallback={<p role="status">Loading billet laboratory history...</p>}>
      <BilletLaboratoryPanel kind="cast_billet_lot" id={id} search={await searchParams} />
    </Suspense>
  </div>;
}
