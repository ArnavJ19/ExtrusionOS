import { machineIdentities } from "@/lib/data/record-reads";
import { RecordNextAction } from "@/components/modules/shared/record-next-action";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { HeatWorkspace } from "@/components/modules/foundry/heat-workspace";
import { RecordHistory } from "@/components/modules/shared/record-history";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { findFoundryChargeLots } from "@/lib/actions/foundry-workstream";
import { HEAT_OPERATORS, hasFoundryRole, normalizeFoundryAlloy } from "@/lib/foundry/workstream";
import { createClient } from "@/lib/supabase/server";
import { PRESS_ASSET_ROLES } from "@/lib/press/asset-performance";
import { fmtKg } from "@/lib/press/types";
import { ErpControlPanel } from "@/components/modules/erp-control-panel";
import { foundryBatchControls } from "@/lib/workflow/erp-control-panels";
import { getApprovedAlloySpecificationAction } from "@/lib/actions/fs-foundation";
import { ChemistryResultForm } from "@/components/modules/quality/chemistry-result-form";
import { BilletLaboratoryPanel } from "@/components/modules/foundry/billet-laboratory-panel";
import type { DetailSearch } from "@/components/modules/shared/detail-record-pages";
import { Suspense } from "react";
import { heatRecallRoles } from "@/lib/workflow/heat-recall";

export default async function FoundryBatchDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<DetailSearch> }) {
  const { id } = await params;
  const context = await getSessionContext();
  if (!can(context.role, "read", "foundry")) redirect("/dashboard");
  const supabase = await createClient();
  const { data: heat, error } = await supabase.from("foundry_batches")
    .select("id,batch_number,alloy,temper,furnace_number,status,charge_basis,billet_count,required_furnace_charge_kg,total_billet_weight_density_kg,notes")
    .eq("company_id", context.companyId).eq("id", id).maybeSingle();
  if (error) return <p role="alert">The heat record could not be loaded.</p>;
  if (!heat) notFound();
  const company = context.companyId;
  const byHeat = (name: string, fields: string) => (supabase as any).from(name).select(fields).eq("company_id", company).eq("heat_id", id);
  const alloy = normalizeFoundryAlloy(String(heat.alloy));
  const [sheet, result, specification, samples, runs, recipes, machines, treatments, loss, packets, lots, recycled] = await Promise.all([
    byHeat("foundry_charge_sheets", "charged_kg,predicted_chemistry,weighed_lots").maybeSingle(),
    supabase.from("foundry_cast_results").select("good_billet_count,measured_good_weight_kg,measured_reject_kg,dross_kg,dross_lot_id,reject_scrap_lot_id,unexplained_kg,melt_loss_kg,tolerance_kg,recorded_by,weighing_reference").eq("company_id", company).eq("foundry_batch_id", id).maybeSingle(),
    supabase.from("alloy_specifications").select("id,alloy,revision,standard_reference,limits,status,created_by,approved_by").eq("company_id", company).eq("alloy", alloy).eq("status", "approved").maybeSingle(),
    supabase.from("foundry_chemistry_tests").select("id,result,sample_stage,capture_source,specification_id,spectrometer_reference,concession_reason,approved_by,tested_by,tested_at,element_results").eq("company_id", company).eq("foundry_batch_id", id).order("tested_at", { ascending: false }).order("id", { ascending: false }).limit(20),
    byHeat("foundry_homogenising_runs", "id,status,recipe_id,machine_id,loaded_kg,started_at,ended_at,loaded_by,review_note,evidence_reference").order("started_at", { ascending: false }).limit(10),
    supabase.from("treatment_recipes").select("id,name,revision,status").eq("company_id", company).eq("process", "homogenising").order("revision", { ascending: false }).limit(30),
    machineIdentities(supabase, company).eq("machine_type", "aging_oven").eq("is_active", true).order("machine_name").limit(30),
    byHeat("foundry_treatment_log", "id,treatment,value,unit,reference").order("recorded_at", { ascending: false }).limit(20),
    byHeat("metal_cast_loss_reviews", "documented_loss_kg,reason").order("reviewed_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("foundry_instrument_events").select("id,kind,instrument_code,packet_id,readings")
      .eq("company_id", company).eq("subject_kind", "heat").eq("subject_id", id).order("measured_at", { ascending: false }).limit(40),
    heat.charge_basis === "weighed" && heat.status === "planned" && hasFoundryRole(context.role, HEAT_OPERATORS)
      ? findFoundryChargeLots("") : null,
    [...PRESS_ASSET_ROLES, "quality"].some(role => role === context.role) && !context.dealerId
      ? supabase.rpc("fs_asset_performance", { p_command: "heat", p_payload: { heat_id: id } }) : null,
  ]);
  const ids = (runs.data ?? []).map((run: { id: string }) => run.id);
  const observations = ids.length ? await supabase.from("foundry_homogenising_observations").select("id,run_id,temperature_c,source,observed_at")
    .eq("company_id", company).in("run_id", ids).order("observed_at").limit(200) : null;
  const readFailed = [sheet, result, specification, samples, runs, recipes, machines, treatments, loss, packets, observations]
    .some(item => item?.error) || lots?.ok === false;
  const controls = await foundryBatchControls(supabase, context, id);
  const approvedSpecification = await getApprovedAlloySpecificationAction(String(heat.alloy ?? ""));
  return <div className="space-y-6">
    <PageHeader title={heat.batch_number} description="Foundry heat" backHref="/foundry" backLabel="Foundry" />
    <div className="flex flex-wrap gap-4 text-sm font-semibold underline">
      {can(context.role, "update", "foundry") && (heat.status === "planned" || heat.charge_basis === "legacy") ? <Link href={`/foundry/${id}/edit`}>Edit heat plan</Link> : null}
      <Link href="/foundry/specifications">Alloy specifications</Link>
      <Link href="/foundry/reconciliation">Metal reconciliation</Link>
      {!context.dealerId ? <Link href={`/production/metal-trace?kind=heat&q=${id}`}>Trace bundles and invoices from this heat</Link> : null}
      {!context.dealerId && heatRecallRoles.includes(context.role) ? <Link href={`/foundry/${id}/recall`}>Open heat recall and NCR</Link> : null}
    </div>
    <RecordNextAction context={context} record={{ kind: "heat", id, status: heat.status }} />
    {heat.notes ? <p className="text-sm text-slate-600">{heat.notes}</p> : null}
    {recycled?.data ? <section aria-label="Recycled content" className="rounded-2xl border bg-white p-4">
      <h2 className="font-bold">Recycled content of charged metal</h2>
      <p className="text-sm text-slate-700"><strong>{recycled.data.recycled_percent}%</strong> · {fmtKg(recycled.data.recycled_kg, 3)} of {fmtKg(recycled.data.charged_kg, 3)} charged</p>
      <p className="text-xs text-slate-600">Based on recorded scrap and purchased aluminium chips on this heat’s weigh sheet.</p>
    </section> : null}
    {readFailed ? <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Some heat evidence could not be loaded. Refresh before posting another action.</p> : null}
    <HeatWorkspace heat={heat} actor={context.userId} role={context.role} sheet={sheet.data} result={result.data}
      specification={specification.data} samples={samples.data ?? []} runs={runs.data ?? []}
      recipes={(recipes.data ?? []).filter(recipe => recipe.status === "approved").map(recipe => [recipe.id, `${recipe.name} · revision ${recipe.revision}`])}
      machines={(machines.data ?? []).map(machine => [machine.id, machine.machine_name])}
      treatments={treatments.data ?? []} observations={observations?.data ?? []} lossReview={loss.data}
      packets={packets.data ?? []} lots={lots?.ok ? lots.data : []} />
    <ErpControlPanel title="Cast result and chemistry release" actions={controls} />
    {!context.dealerId && ["owner", "admin", "quality", "factory_manager", "production_manager"].includes(context.role) && !["planned", "cancelled"].includes(heat.status) ? <section className="space-y-4 rounded-2xl border bg-white p-5">
      <h2 className="text-lg font-bold">Measured chemistry</h2>
      {approvedSpecification.success && approvedSpecification.specification ? <ChemistryResultForm key={approvedSpecification.specification.id} batchId={id} specification={approvedSpecification.specification} /> : <p role="alert" className="text-sm text-amber-800">{!approvedSpecification.success ? approvedSpecification.error : "No approved alloy specification is available. Quality must approve the applicable standard before a heat can be released."}</p>}
      <Link className="font-bold text-orange" href="/quality/alloy-specifications">View approved specifications</Link>
    </section> : null}
    <Suspense fallback={<p role="status">Loading billet laboratory history...</p>}>
      <BilletLaboratoryPanel kind="cast_billet_lot" id={id} search={await searchParams} />
    </Suspense>
    {!context.dealerId ? <RecordHistory type="foundry_batches" id={id} /> : null}
  </div>;
}
