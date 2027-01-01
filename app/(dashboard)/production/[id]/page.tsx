import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { formatWeight } from "@/lib/utils/format";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { RecordHistory } from "@/components/modules/fs-batch4/record-history";
import { RecordFollow } from "@/components/modules/notifications/record-follow";
import { JobQualityEvidence } from "@/components/modules/quality/quality-evidence";
import { canFollow } from "@/lib/workflow/subscriptions";
import { WorkRequirementsPanel } from "@/components/modules/orders/work-requirements-panel";
import { notFound, redirect } from "next/navigation";
import { RecordDetailClient } from "@/components/modules/operations/record-detail-client";
import { ProductionOutputWorkflow } from "@/components/modules/production-output-workflow";
import { ErpControlPanel } from "@/components/modules/erp-control-panel";
import { ScannedBilletForm } from "@/components/modules/production/scanned-billet-form";
import { issueScannedBilletAction } from "@/lib/actions/scan-issue";
import { productionJobControls } from "@/lib/workflow/erp-control-panels";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { ProductionExceptions } from "@/components/modules/operations/operator-tools";
import { ProductionPerformancePanel } from "@/components/modules/production-performance-panel";
import { buildProductionJobEvidence } from "@/lib/calculations/production-performance";
import { ProductionReadinessPanel } from "@/components/modules/production/production-readiness-panel";
import { canPlaceHolds, canReadHolds, readinessResponseSchema, type ReadinessResponse } from "@/lib/workflow/production-readiness";
import { RelatedWorkPanel } from "@/components/modules/home-work/related-work-panel";
import { CopySummaryButton } from "@/components/modules/dispatch-autopilot/share";
import { canInternalSummary, canSummarise } from "@/lib/dispatch-autopilot/commands";
import { PressJobPanel } from "@/components/modules/press/press-job-panel";
import { JobRecipePanel } from "@/components/modules/intelligence/press-recipes";
import { PostPressStages } from "@/components/modules/press/post-press-stages";
import { PRESS_ASSET_ROLES } from "@/lib/press/asset-performance";
import { OVEN_OPERATORS, PRESS_PLANNING_ROLES } from "@/lib/intelligence/press-planning";
import { BilletLengthPanel } from "@/components/modules/autopilot-batch6/billet-length";
import { JobDieWarnings } from "@/components/modules/autopilot-batch8/die-availability";
import { JobRegisterRows } from "@/components/modules/autopilot-batch9/job-registers";
import { JobEnergyPanel } from "@/components/modules/autopilot-batch10/energy";
import { JobCrewPanel } from "@/components/modules/autopilot-batch10/crew";
import { JobCutPanel } from "@/components/modules/autopilot-batch10/cut-combine";
import { CREW_ROLES, CUT_ROLES, ENERGY_ROLES } from "@/lib/autopilot-batch10/commands";
import Link from "next/link";
import { databaseReturnTo } from "@/lib/preferences/workspace-preferences";
import { qualityLink, sharedJobReaders, traceHref, traceReaders } from "@/lib/quality/workstream";
import { JobLineEvidence } from "@/components/modules/production/job-line-evidence";
import { JobLinePlan } from "@/components/modules/production/job-line-plan";
import { SharedFinishingLotForm } from "@/components/modules/production/shared-finishing-lot-form";
import { ProductionHandoffPanel } from "@/components/modules/production/production-handoff-panel";
import { productionLineLimit, productionLinePlannerRoles, type ProductionLineAllocation } from "@/lib/workflow/production-line-output";
import { loadBilletSourceEvidence } from "@/lib/production/billet-source-evidence";
import { Suspense } from "react";
import { listActiveStaff } from "@/lib/data/record-reads";

const SCRAP_RECORD_LIMIT = 200;

export default async function ProductionJobDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ returnTo?: string | string[] }> }) {
  const { id } = await params;
  const backHref = databaseReturnTo((await searchParams)?.returnTo, "/production");
  const context = await getSessionContext();
  if (!can(context.role, "read", "production")) redirect("/dashboard");

  const supabase = await createClient();
  const [jobResult, billetResult, scrapResult, exceptionResult] = await Promise.all([
    supabase
      .from("production_jobs")
      .select("id, job_number, status, planned_quantity_kg, pieces, length_per_piece_m, actual_quantity_kg, actual_pieces, actual_meters, finishing_type, order_id, source_line_id, die_id, machine_id, profile_id, updated_at")
      .eq("company_id", context.companyId)
      .eq("id", id)
      .maybeSingle(),
    supabase
      .from("foundry_billets")
      .select("id, weight_kg, measured_weight_kg, status, foundry_batch_id, outsourced_batch_id")
      .eq("company_id", context.companyId)
      .eq("production_job_id", id),
    supabase
      .from("scrap_records")
      .select("id, weight_kg")
      .eq("company_id", context.companyId)
      .eq("production_job_id", id)
      .limit(SCRAP_RECORD_LIMIT + 1),
    supabase
      .from("production_input_exceptions")
      .select("id")
      .eq("company_id", context.companyId)
      .eq("production_job_id", id)
      .maybeSingle()
  ]);
  const job = jobResult.data;
  if (jobResult.error || !job) notFound();
  if (billetResult.error) throw new Error("Could not load linked billet input for this production job.");
  const canPlanLines = !context.dealerId && productionLinePlannerRoles.some(role => role === context.role)
    && job.status === "planned" && Boolean(job.source_line_id && job.updated_at && job.order_id)
    && Number(job.length_per_piece_m) > 0;
  const [allocationResult, compatibleResult] = await Promise.all([
    supabase.from("production_job_lines").select("allocation_id, order_item_id, planned_quantity_kg, actual_quantity_kg, actual_pieces, actual_meters, order_items(item_description, section_number)")
      .eq("company_id", context.companyId).eq("production_job_id", id).order("linked_at").order("order_item_id").limit(productionLineLimit + 1),
    canPlanLines ? supabase.from("order_items").select("id, item_description, section_number, finishing_type, die_id, drawing_document_id, drawing_revision, alloy_id, temper_id")
      .eq("company_id", context.companyId).eq("order_id", job.order_id).eq("profile_id", job.profile_id)
      .eq("length_per_piece_m", job.length_per_piece_m).order("created_at").order("id").limit(100)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const orderLabel = (line: { item_description?: string | null; section_number?: string | null } | null, index: number) =>
    `Line ${line?.section_number || index + 1}${line?.item_description ? ` - ${line.item_description}` : ""}`;
  const allocations: ProductionLineAllocation[] | null = allocationResult.error || (allocationResult.data?.length ?? 0) > productionLineLimit
    ? null : (allocationResult.data ?? []).map((line, index) => ({
      order_item_id: line.order_item_id, planned_quantity_kg: Number(line.planned_quantity_kg),
      actual_quantity_kg: line.actual_quantity_kg == null ? null : Number(line.actual_quantity_kg),
      actual_pieces: line.actual_pieces == null ? null : Number(line.actual_pieces),
      label: orderLabel(Array.isArray(line.order_items) ? line.order_items[0] : line.order_items, index)
    }));
  const primary = compatibleResult.data?.find(line => line.id === job.source_line_id);
  const compatible = (compatibleResult.data ?? []).flatMap((line, index) => primary
    && (line.finishing_type ?? "mill_finish") === (job.finishing_type ?? "mill_finish") && (!line.die_id || line.die_id === job.die_id)
    && line.drawing_document_id === primary.drawing_document_id && line.drawing_revision === primary.drawing_revision
    && line.alloy_id === primary.alloy_id && line.temper_id === primary.temper_id
    ? [{ id: line.id, label: orderLabel(line, index) }] : []);
  const linkedBillets = billetResult.data ?? [];
  const canReadSources = !context.dealerId && can(context.role, "read", "foundry");
  const usedBillets = linkedBillets.filter(billet => ["issued", "consumed"].includes(billet.status));
  const sourceEvidence = canReadSources && usedBillets.length ? await loadBilletSourceEvidence(supabase, context.companyId,
    usedBillets.map(billet => ({ ...billet, production_job_id: id }))) : null;
  const materialSources = sourceEvidence?.byJob.get(id);
  const scrapRecords = scrapResult.error || (scrapResult.data ?? []).length > SCRAP_RECORD_LIMIT ? null : scrapResult.data ?? [];
  const reversalResult = scrapRecords && scrapRecords.length
    ? await supabase.from("scrap_record_reversals").select("scrap_record_id, reversed_weight_kg").eq("company_id", context.companyId).in("scrap_record_id", scrapRecords.map((record) => record.id))
    : { data: [], error: null };
  const evidence = buildProductionJobEvidence({
    status: job.status,
    plannedOutputKg: job.planned_quantity_kg,
    actualOutputKg: job.actual_quantity_kg,
    billets: linkedBillets,
    scrapRecords,
    reversals: reversalResult.error ? null : reversalResult.data ?? [],
    inputExceptionRecorded: Boolean(exceptionResult.data)
  });
  // Same billet statuses and measured-else-nominal weight basis as the completion transaction.
  const floorJob = {
    ...job,
    linked_billet_count: evidence.billetInput.count,
    linked_billet_input_kg: evidence.billetInput.inputKg,
    existing_scrap_kg: evidence.scrapKg === null ? null : evidence.scrapKg + evidence.reversedScrapKg
  };

  const canUpdate = can(context.role, "update", "production");
  const finishingAllocations = canUpdate && !context.dealerId && job.status === "completed" &&
    (job.finishing_type ?? "mill_finish") !== "mill_finish" && (allocations?.length ?? 0) > 1
    ? (allocationResult.data ?? []).flatMap((line, index) => Number(line.actual_quantity_kg) > 0 && line.allocation_id ? [{
      id: line.allocation_id, label: allocations?.[index]?.label ?? "Order line", kg: Number(line.actual_quantity_kg),
      pieces: Number(line.actual_pieces), metres: Number(line.actual_meters)
    }] : []) : [];
  const canCorrect = ["owner", "admin", "production_manager"].includes(context.role);
  const controls = await productionJobControls(supabase, context, id);
  const visibleControls = (allocations?.length ?? 0) > 1 || allocations === null
    ? controls.filter(control => control.key !== "stock_from_surplus") : controls;
  // UPGRADE_EOS features 63 and 72: readiness is computed by the database with its start rules.
  const showReadiness = !context.dealerId && canReadHolds(context.role);
  let readiness: ReadinessResponse | null = null;
  let readinessMessage: string | null = null;
  let people: { id: string; name: string }[] = [];
  if (showReadiness) {
    const [readinessResult, peopleResult] = await Promise.all([
      supabase.rpc("production_hold_command", { p_command: "holds.readiness", p_payload: { job_id: id } }),
      canPlaceHolds(context.role)
        ? listActiveStaff(supabase, context.companyId)
          .in("role", ["owner", "admin", "factory_manager", "production_manager", "production", "quality"]).order("full_name").limit(200)
        : Promise.resolve({ data: [], error: null })
    ]);
    const parsed = readinessResponseSchema.safeParse(readinessResult.data);
    if (readinessResult.error) {
      readinessMessage = ["PGRST202", "42883", "42P01"].includes(readinessResult.error.code ?? "")
        ? "Readiness and hold tools are not available on this database yet. The database upgrade must be applied first."
        : "Readiness could not be checked. Refresh before starting this job.";
    } else if (parsed.success) readiness = parsed.data;
    people = (peopleResult.data ?? []).map((person: { id: string; full_name: string | null }) => ({ id: person.id, name: person.full_name || "Employee" }));
  }
  return (
    <div id="production-readiness" className="space-y-6">
      <PageHeader title={`Job ${job.job_number}`} backHref={backHref} backLabel="Back to Production" status={<Badge value={String(job.status)} />}
        description={[job.planned_quantity_kg == null ? null : `Planned ${formatWeight(job.planned_quantity_kg)}`, job.pieces == null ? null : `${job.pieces} pieces`].filter(Boolean).join(" · ") || undefined}
        actions={<>
          <a href="#job-details" className="inline-flex min-h-11 items-center rounded-xl border border-neutral-200 bg-white px-4 text-sm font-bold">Job details</a>
          {canUpdate ? <Link href={`/production/${id}/edit`} className="inline-flex min-h-11 items-center rounded-xl bg-neutral-950 px-4 text-sm font-bold text-white hover:bg-neutral-800">Edit</Link> : null}
        </>} />
      {!context.dealerId && (PRESS_PLANNING_ROLES as readonly string[]).includes(context.role) &&
        <div id="process-recipe"><JobRecipePanel jobId={id} canRecord={(OVEN_OPERATORS as readonly string[]).includes(context.role)} /></div>}
      {/* AP-096: a paper job card with a QR, for a press without a tablet. AP-065: a die that is away is flagged on the job. */}
      {!context.dealerId && !["completed", "cancelled"].includes(String(job.status)) ? <div className="flex flex-wrap gap-2"><a href={`/api/pdf/job-card/${id}`} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center rounded-xl border border-neutral-300 bg-white px-4 text-sm font-bold">Print job card</a></div> : null}
      {!context.dealerId && job.die_id && ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "sales_manager", "sales", "viewer"].includes(context.role) ? <JobDieWarnings jobId={id} /> : null}
      {!context.dealerId && ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "inventory_manager"].includes(context.role)
        ? <PressJobPanel jobId={id} role={context.role} today={getBusinessDateBoundaries().today} /> : null}
      {!context.dealerId && ["owner", "admin", "factory_manager", "production_manager", "production"].includes(context.role) && ["planned", "ready", "on_hold"].includes(String(job.status))
        ? <BilletLengthPanel jobId={id} canChoose={["owner", "admin", "factory_manager", "production_manager"].includes(context.role)} /> : null}
      {!context.dealerId && ["owner", "admin", "factory_manager", "production_manager", "production"].includes(context.role) ? <JobRegisterRows jobId={id} /> : null}
      {!context.dealerId && (CUT_ROLES as readonly string[]).includes(context.role) ? <JobCutPanel jobId={id} /> : null}
      {!context.dealerId && (CREW_ROLES as readonly string[]).includes(context.role) ? <JobCrewPanel jobId={id} /> : null}
      {!context.dealerId && (ENERGY_ROLES as readonly string[]).includes(context.role) ? <JobEnergyPanel jobId={id} /> : null}
      <ProductionOutputWorkflow job={floorJob} canUpdate={canUpdate} canCorrect={canCorrect} allocations={allocations} />
      {!context.dealerId && [...PRESS_ASSET_ROLES, "quality"].some(role => role === context.role) ? <PostPressStages jobId={id} role={context.role} /> : null}
      {!context.dealerId ? <WorkRequirementsPanel companyId={context.companyId} role={context.role} stage="production" orderId={job.order_id} /> : null}
      {!context.dealerId && canFollow(context.role, "production_job") ? <RecordFollow entityType="production_job" entityId={id} /> : null}
      <ProductionPerformancePanel evidence={evidence} />
      {showReadiness ? (
        <ProductionReadinessPanel
          key={`${context.companyId}:${context.userId}:${id}`}
          jobId={id}
          initial={readiness}
          unavailableMessage={readinessMessage}
          links={{ jobId: id, orderId: job.order_id, dieId: job.die_id, machineId: job.machine_id, profileId: job.profile_id }}
          canWrite={canPlaceHolds(context.role)}
          role={context.role}
          people={people}
        />
      ) : null}
      <div id="production-controls" className="space-y-3">
        {visibleControls.some(control => control.key === "production_issue_billets") ? <ScannedBilletForm action={issueScannedBilletAction.bind(null,id)} /> : null}
        <ErpControlPanel title="Production controls" description="Billet issue, input evidence, surplus to stock and scrap corrections." actions={visibleControls} />
      </div>
      <ProductionExceptions key={`${context.companyId}:${context.userId}:${context.role}:${id}`} context={context} jobId={id} />
      <div id="job-details" className="scroll-mt-28"><RecordDetailClient moduleKey="production" context={context} recordId={id} canEdit={canUpdate} heading={false} /></div>
      {!context.dealerId && <div className="flex flex-wrap gap-4 text-sm">
        {sharedJobReaders.includes(context.role) && <Link href={`/production/${id}/lines`} className={qualityLink}>Production order lines</Link>}
        {sharedJobReaders.includes(context.role) && <Link href={`/production/${id}/record`} className={qualityLink}>Execution record</Link>}
        {traceReaders.includes(context.role) && <Link href={traceHref(id, "job")} className={qualityLink}>Trace production material</Link>}
      </div>}
      {canSummarise("job", context.role, Boolean(context.dealerId)) ? <CopySummaryButton kind="job" id={id} canInternal={canInternalSummary("job", context.role, Boolean(context.dealerId))} /> : null}
      <Suspense fallback={<p role="status">Loading production handoffs...</p>}>
        <ProductionHandoffPanel scope={{ kind: "job", id }} />
      </Suspense>
      {!context.dealerId && ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "viewer"].includes(context.role)
        ? <Suspense fallback={<p role="status">Loading quality evidence...</p>}><JobQualityEvidence jobId={id} role={context.role} /></Suspense> : null}
      <JobLineEvidence jobId={id} orderId={job.order_id} allocations={allocations}>
        {materialSources ? <div>
          <h3 className="text-sm font-semibold">Issued billet sources</h3>
          {materialSources.links.size ? <ul className="space-y-1 text-sm">{[...materialSources.links.values()].map(source =>
            <li key={source.href}><Link className="underline" href={source.href}>{source.label}</Link></li>)}</ul> : null}
          {sourceEvidence?.unavailable ? <p role="alert" className="text-sm">Some material sources could not be loaded.</p> : null}
          {materialSources.unresolved ? <p className="text-sm text-amber-800">Some issued billets lack a visible, reconciled heat or purchased lot.</p> : null}
        </div> : null}
        {canPlanLines && compatibleResult.error ? <p role="alert">Matching order lines could not be loaded. Refresh before allocating the job.</p> : null}
        {canPlanLines && allocations?.some(line => line.order_item_id === job.source_line_id) && (compatible.length > 1 || allocations.length > 1)
          ? <JobLinePlan key={job.updated_at} jobId={id} primaryLine={job.source_line_id} version={job.updated_at} plannedKg={Number(job.planned_quantity_kg)}
              plannedPieces={job.pieces == null ? null : Number(job.pieces)} allocations={allocations} options={compatible} /> : null}
      </JobLineEvidence>
      {finishingAllocations.length ? <SharedFinishingLotForm allocations={finishingAllocations} /> : null}
      {!context.dealerId && job.status === "completed" ? <Link href={`/production/metal-balance?stage=extrusion&id=${id}`} className="inline-block text-sm font-semibold underline">Review metal balance for this press run</Link> : null}
      {!context.dealerId ? <RelatedWorkPanel kind="job" id={id} role={context.role} /> : null}
      {!context.dealerId && ["owner", "admin", "accounts"].includes(context.role) && job.status === "completed"
        ? <a href={`/insights/costing/jobs/${id}`} className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 text-sm font-semibold">Actual cost of this job</a> : null}
      {!context.dealerId ? <RecordHistory entityType="production_job" entityId={id} /> : null}
    </div>
  );
}
