import { RecordMedia } from "@/components/modules/floor/media-capture";
import { RecordFollow } from "@/components/modules/notifications/record-follow";
import { canFollow } from "@/lib/workflow/subscriptions";
import { WorkRequirementsPanel } from "@/components/modules/orders/work-requirements-panel";
import { RecordDetailClient } from "@/components/modules/operations/record-detail-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { ErpControlPanel } from "@/components/modules/erp-control-panel";
import { qualityRejectControls } from "@/lib/workflow/erp-control-panels";
import { InspectionResultsPanel } from "@/components/modules/quality/inspection-plans";
import { canEditPlans, canReadPlans, evaluationSchema } from "@/lib/workflow/inspection-plans";
import { QueryErrorNotice } from "@/components/ui/query-error-notice";
import Link from "next/link";
import { entityLink } from "@/lib/entities/registry";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { canRunErpControl } from "@/lib/workflow/erp-control-roles";
import { Suspense } from "react";
import { FactoryAssistantDraftLink } from "@/components/modules/factory-assistant-link";
import { qualityLink, traceHref, traceReaders } from "@/lib/quality/workstream";
import { QcReversalPanel } from "@/components/modules/orchestration/qc-reversal-panel";
import { getFloorLanguage } from "@/lib/i18n/floor-server";
import { canReadOrchestration } from "@/lib/workflow/orchestration";

export default async function QualityInspectionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const context = await getSessionContext();
  const mayReadQuality = can(context.role, "read", "quality");
  const mayInspectStock = canRunErpControl(context.role, "stock_qc_release");
  if (context.dealerId || (!mayReadQuality && !mayInspectStock)) redirect("/dashboard");
  const supabase = await createClient();
  const { data: inspection } = await supabase
    .from("quality_inspections")
    .select("id, status, quantity_checked_kg, profile_stock_batch_id, stock_source_job_id, production_job_id, inspection_die_id, inspection_machine_id, inspector_id, inspector_name, specification_revision_id")
    .eq("company_id", context.companyId)
    .eq("id", id)
    .maybeSingle();
  const terminal = ["approved", "rejected", "rework", "reversed"].includes(String(inspection?.status ?? ""));
  const stockInspection = Boolean(inspection?.profile_stock_batch_id);
  if (!mayReadQuality && !stockInspection) redirect("/dashboard");
  const reversalLink = inspection && canReadOrchestration(context.role)
    ? await supabase.from("quality_inspections").select("reversal_id").eq("company_id", context.companyId).eq("id", id).maybeSingle() : null;
  const reversalId = (reversalLink?.data as { reversal_id?: string | null } | null)?.reversal_id ?? null;
  const lang = inspection ? await getFloorLanguage() : "en";
  const controls = inspection && !stockInspection ? qualityRejectControls(context, inspection as any) : [];
  const [planResult, billets, stock] = inspection && !context.dealerId ? await Promise.all([
    supabase.rpc("inspection_plan_command", { p_command: "inspection.plan", p_payload: { inspection_id: id } }),
    supabase.from("quality_inspection_billet_sources").select("billet_issue_id, foundry_batch_id, outsourced_batch_id")
      .eq("company_id", context.companyId).eq("inspection_id", id).order("billet_issue_id").limit(100),
    stockInspection ? supabase.from("profile_stock_batches").select("bundle_number, qc_status")
      .eq("company_id", context.companyId).eq("id", inspection.profile_stock_batch_id).maybeSingle() : Promise.resolve(null),
  ]) : [null, null, null];
  const jobId = inspection?.production_job_id ?? inspection?.stock_source_job_id;
  const links = [entityLink("profile_stock_batch", inspection?.profile_stock_batch_id), entityLink("production_job", jobId),
    entityLink("die", inspection?.inspection_die_id), entityLink("machine", inspection?.inspection_machine_id)];
  const lotLinks = (billets?.data ?? []).flatMap((row) => [entityLink("foundry_batch", row.foundry_batch_id),
    entityLink("outsourced_billet_batch", row.outsourced_batch_id)].filter((link) => link !== null));
  const sources = [...new Map([...links, ...lotLinks].filter((link) => link && hasRouteAccess(link.href, context.role)).map(link => [link!.href, link!])).values()];
  const evaluation = planResult && !planResult.error ? evaluationSchema.safeParse(planResult.data) : null;
  return <div className="space-y-6">
    <RecordDetailClient moduleKey="quality" context={context} recordId={id} canEdit={!terminal && (stockInspection ? mayInspectStock : can(context.role, "update", "quality"))} />
    {inspection && traceReaders.includes(context.role) && <div className="flex flex-wrap gap-4 rounded-xl border border-slate-200 bg-white p-4 text-sm">
      {inspection.profile_stock_batch_id && <Link className={qualityLink} href={traceHref(inspection.profile_stock_batch_id, "stock")}>Trace the inspected bundle</Link>}
      {inspection.production_job_id && <Link className={qualityLink} href={traceHref(inspection.production_job_id, "job")}>Trace the production job</Link>}
      {inspection.specification_revision_id && <Link className={qualityLink} href={traceHref(inspection.specification_revision_id, "drawing")}>Open the recorded drawing revision</Link>}
      {canEditPlans(context.role) && <Link className={qualityLink} href="/tasks/assurance?view=instruments">Instrument calibration register</Link>}
    </div>}
    {inspection && canReadOrchestration(context.role) && !reversalLink?.error
      ? <QcReversalPanel inspectionId={id} status={String(inspection.status)} reversalId={reversalId} role={context.role} lang={lang} /> : null}
    {inspection && ["rejected", "rework"].includes(inspection.status) ? <Suspense fallback={null}>
      <FactoryAssistantDraftLink kind="ncr" id={id}>Draft NCR summary</FactoryAssistantDraftLink>
    </Suspense> : null}
    {inspection ? <section className="space-y-3 rounded-2xl border bg-white p-4 text-sm" aria-label="Inspection sources">
      <h2 className="font-bold">Inspection sources</h2>
      <p>Inspector {inspection.inspector_name ?? "unavailable"}{inspection.inspector_id ? " · Signed-in staff identity recorded" : " · Historical record"}</p>
      {stockInspection ? <p>Finished stock {stock?.data?.bundle_number ?? "unnumbered"}{stock?.data?.qc_status ? ` · ${String(stock.data.qc_status).replaceAll("_", " ")}` : ""}</p> : null}
      {sources.length ? <ul className="flex flex-wrap gap-3">{sources.map(source => <li key={source.href}><Link className="font-semibold underline" href={source.href}>{source.label}</Link></li>)}</ul> : null}
      {billets?.error ? <p role="alert">Billet issue evidence could not be loaded.</p> : jobId && !lotLinks.length ? <p>No cast heat or purchased lot was keyed on this inspection.</p> : null}
      {billets?.data?.length === 100 ? <p>Showing up to 100 issued billets. Open the production job for its material history.</p> : null}
    </section> : null}
    {!context.dealerId && !stockInspection ? <WorkRequirementsPanel companyId={context.companyId} role={context.role} stage="quality" source={{ type: "quality_inspection", id }} /> : null}
    {evaluation?.success ? <InspectionResultsPanel inspectionId={id} initial={evaluation.data} canRecord={canEditPlans(context.role)} contextScope={`${context.companyId}:${context.userId}:${context.role}`} referenceHref={evaluation.data.state !== "no_plan" && canReadPlans(context.role) ? `/quality/plans/${evaluation.data.plan_id}` : undefined} /> : inspection && !context.dealerId ? <QueryErrorNotice messages={["The applicable inspection reference could not be loaded. Refresh before recording observations or assuming no plan applies."]} /> : null}
    {inspection && !context.dealerId ? <RecordMedia parentKind="quality_inspection" parentId={id} canAdd={!terminal || inspection.status !== "approved"} /> : null}
    {!context.dealerId && canFollow(context.role, "quality_inspection") ? <RecordFollow entityType="quality_inspection" entityId={id} /> : null}
    <ErpControlPanel title="Rejected material" actions={controls} />
  </div>;
}
