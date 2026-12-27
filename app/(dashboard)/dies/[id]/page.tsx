import { RecordMedia } from "@/components/modules/floor/media-capture";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { RecordHistory } from "@/components/modules/fs-batch4/record-history";
import { RecordHistory as AccessRecordHistory } from "@/components/modules/shared/record-history";
import Link from "next/link";
import { Suspense } from "react";
import { DieRunHistory } from "@/components/modules/dies/die-run-history";
import type { DetailSearch } from "@/components/modules/shared/detail-record-pages";
import { ArrowLeft, Pencil } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { getDieRisks } from "@/lib/calculations/operations";
import { formatCurrency, formatDate, formatWeight } from "@/lib/utils/format";
import { DieDetailTabs } from "@/components/modules/dies/die-detail-tabs";
import { DieDwellHistory } from "@/components/modules/intelligence/die-oven";
import { PRESS_PLANNING_ROLES } from "@/lib/intelligence/press-planning";
import { DieNitridingForm } from "@/components/modules/dies/die-nitriding-form";
import { TechnicalDocumentUpload } from "@/components/modules/shared/technical-document-upload";
import { GenerateReportButton } from "@/components/modules/shared/generate-report-button";
import { ReportDownloadList } from "@/components/modules/shared/report-download-list";
import { RevisionHistory } from "@/components/modules/shared/revision-history";
import { LocationGuidance } from "@/components/modules/operations/operator-tools";
import { RelatedWorkPanel } from "@/components/modules/home-work/related-work-panel";
import { DieServicePanel } from "@/components/modules/press/die-service";
import { DieWeightPanel } from "@/components/modules/autopilot-batch6/weight";
import { DiePerformancePanel } from "@/components/modules/autopilot-batch8/die-attention";
import { DieAvailabilityPanel } from "@/components/modules/autopilot-batch8/die-availability";
import { SpcDiePanel } from "@/components/modules/autopilot-batch8/spc";
import { DIE_HEALTH_ROLES, healthFromStatus, recommendationFromStatus } from "@/lib/dies/intelligence";
import { SPC_READERS } from "@/lib/autopilot-batch8/commands";
import { RecordShortcut } from "@/components/layout/record-shortcut";
import { RecordNextAction } from "@/components/modules/shared/record-next-action";
function DetailItem({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs font-black uppercase tracking-[0.12em] text-slate-500">{label}</p>
      <div className="mt-1 text-sm font-bold text-slate-950">{value || <span className="text-slate-400">Not Captured</span>}</div>
    </div>
  );
}

export default async function DieDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<DetailSearch> }) {
  const { id } = await params;
  const search = (await searchParams) ?? {};
  const context = await getSessionContext();
  if (!can(context.role, "read", "dies")) redirect("/dashboard");

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("dies")
    .select("id, company_id, die_number, profile_id, customer_id, ownership_type, die_status, rack_location, total_production_kg, total_runs, last_used_date, die_manufacturer, die_cost, purchase_date, correction_history, drawing_url, notes, created_at, updated_at, die_code, die_type, number_of_cavities, application_category, end_use_industry, press_compatibility, priority_level, die_diameter_mm, die_thickness_mm, die_stack_height_mm, backer_diameter_mm, bolster_diameter_mm, bearing_length_mm, entry_angle_degrees, relief_angle_degrees, tongue_ratio, extrusion_ratio, ccd_mm, output_per_stroke_kg, drawing_revision, drawing_approval_status, die_steel_grade, manufacturing_date, receipt_date, heat_treatment_status, hardness_before_nitriding, hardness_after_nitriding, hrc_value, hv_value, dimensional_inspection_status, average_recovery_percent, performance_grade, die_blocked_reason, die_retirement_reason, storage_bin, approved_at, aluminium_profiles!dies_profile_id_fkey(profile_code, profile_name, section_weight_kg_per_m, application_category), customers(customer_name, company_name, phone, gst_number)")
    .eq("id", id)
    .eq("company_id", context.companyId)
    .single();

  // Each related record is a single row, which the generated query type describes as a list.
  const die = data as Record<string, any> | null;
  if (error || !die) {
    return (
      <div className="space-y-4">
        <Link href="/dies" className="inline-flex items-center gap-2 text-sm font-black text-slate-500 transition hover:text-orange"><ArrowLeft className="h-4 w-4" /> Back to Dies</Link>
        <Card><CardContent><p className="font-black text-slate-950">Die not found</p></CardContent></Card>
      </div>
    );
  }

  // Load related data
  const [trialsResult, correctionsResult, nitridingsResult, documentsResult, productionCount] = await Promise.all([
    supabase.from("die_trials").select("id, company_id, die_id, trial_date, trial_result, output_quality, dimensional_status, surface_status, correction_required, remarks, created_at, trial_press, trial_billet_alloy, container_temperature_c, exit_temperature_c, quench_method, surface_finish_result, trial_recovery_percent").eq("company_id", context.companyId).eq("die_id", id).order("trial_date", { ascending: false }).limit(50),
    supabase.from("die_corrections").select("id, company_id, die_id, correction_date, correction_reason, correction_vendor, cost, result_status, notes, created_at, correction_type, vendor_id").eq("company_id", context.companyId).eq("die_id", id).order("correction_date", { ascending: false }).limit(50),
    supabase.from("die_nitriding_history").select("id, company_id, die_id, nitriding_cycle_number, nitriding_vendor, nitriding_date, nitriding_process_type, nitriding_temperature_c, nitriding_duration_hours, case_depth_mm, white_layer_thickness_mm, surface_hardness, core_hardness, pre_nitriding_cleaning_done, post_nitriding_inspection_done, tons_since_last_nitriding, runs_since_last_nitriding, next_nitriding_due_date, status, notes, created_at, updated_at, vendor_id").eq("company_id", context.companyId).eq("die_id", id).order("nitriding_date", { ascending: false }).limit(50),
    supabase.from("technical_documents").select("id, company_id, document_type, linked_entity_type, linked_entity_id, version_number, file_name, file_url, mime_type, uploaded_by, approval_status, approved_at, notes, created_at, updated_at, storage_bucket, storage_path").eq("company_id", context.companyId).eq("linked_entity_type", "die").eq("linked_entity_id", id).order("created_at", { ascending: false }).limit(50),
    supabase.from("production_jobs").select("id", { count: "exact", head: true }).eq("company_id", context.companyId).eq("die_id", id),
  ]);
  // AP-043: die health from the former Die Intelligence page.
  const metricResult = await supabase.from("die_health_metrics").select("health_score, recommendation, rejection_rate, total_rejection_kg, correction_count, trial_count, cost_per_kg, last_correction_date, last_trial_date, updated_at, open_correction_count, kg_since_nitriding, runs_since_nitriding, billets_since_nitriding, last_nitriding_date, next_nitriding_due_date, life_used_percent, rated_life_kg, recent_recovery_percent, previous_recovery_percent, recovery_trend, billets_since_new, measured_press_output_kg").eq("company_id", context.companyId).eq("die_id", id).maybeSingle();
  const showHealthCost = !context.dealerId && (DIE_HEALTH_ROLES as readonly string[]).includes(context.role);

  const customer = die.customers?.company_name || die.customers?.customer_name || "-";
  const profile = die.aluminium_profiles ? `${die.aluminium_profiles.profile_code} · ${die.aluminium_profiles.profile_name}` : "-";
  const risks = getDieRisks(die);

  return (
    <div className="space-y-6">
      {!context.dealerId ? <AccessRecordHistory type="dies" id={id} anchor="audit-history" title="Detailed audit history" /> : null}
      <div className="flex flex-wrap gap-3">
        <RecordShortcut companyId={context.companyId} userId={context.userId} href={`/dies/${id}`} label={die.die_number} moduleKey="dies" recordId={id} />
      </div>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <Link href="/dies" className="mb-3 inline-flex items-center gap-2 text-sm font-black text-slate-500 transition hover:text-orange"><ArrowLeft className="h-4 w-4" /> Back to Dies</Link>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-3xl font-black tracking-tight text-slate-950">Die {die.die_number}</h1>
            <Badge value={die.die_status} />
            <Badge value={die.ownership_type} />
            {die.die_type && <Badge value={die.die_type} />}
            {die.performance_grade && <Badge value={die.performance_grade} />}
          </div>
          <p className="mt-2 text-sm font-medium text-slate-500">Complete die technical identity, performance, trials, corrections, and nitriding history.</p>
        </div>
        <div className="flex flex-wrap gap-2">
        <Link href={`/dies/${die.id}/passport`} className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-slate-900 transition hover:border-orange/60">Engineering passport</Link>
        {can(context.role, "update", "dies") && (
          <Link href={`/dies/${die.id}/edit`} className="inline-flex items-center justify-center gap-2 rounded-xl bg-orange px-4 py-2.5 text-sm font-bold text-white shadow-lg shadow-orange/20 transition hover:bg-orange/90"><Pencil className="h-4 w-4" /> Edit Die</Link>
        )}
        </div>
      </div>

      <RecordNextAction context={context} record={{ kind: "die", id, status: die.die_status }} />
      {/* Metrics */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <div className="metric-card"><p className="relative z-[1] text-xs font-black uppercase tracking-[0.14em] text-slate-500">Total Production</p><p className="relative z-[1] mt-3 text-2xl font-black text-slate-950">{formatWeight(die.total_production_kg)}</p></div>
        <div className="metric-card"><p className="relative z-[1] text-xs font-black uppercase tracking-[0.14em] text-slate-500">Total Runs</p><p className="relative z-[1] mt-3 text-2xl font-black text-slate-950">{die.total_runs ?? 0}</p></div>
        <div className="metric-card"><p className="relative z-[1] text-xs font-black uppercase tracking-[0.14em] text-slate-500">Recovery</p><p className="relative z-[1] mt-3 text-2xl font-black text-slate-950">{die.average_recovery_percent ? `${die.average_recovery_percent}%` : "Not Captured"}</p></div>
        <div className="metric-card"><p className="relative z-[1] text-xs font-black uppercase tracking-[0.14em] text-slate-500">Last Used</p><p className="relative z-[1] mt-3 text-2xl font-black text-slate-950">{formatDate(die.last_used_date)}</p></div>
        <div className="metric-card"><p className="relative z-[1] text-xs font-black uppercase tracking-[0.14em] text-slate-500">Production Jobs</p><p className="relative z-[1] mt-3 text-2xl font-black text-slate-950">{productionCount.count ?? 0}</p></div>
      </div>

      {/* Risks */}
      {risks.length > 0 && (
        <Card className="border-orange/30 bg-orange/5">
          <CardHeader><h2 className="section-title">Die Attention</h2></CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-2">
            {risks.map((risk) => (
              <div key={risk.label} className="rounded-2xl border border-orange/20 bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between gap-3"><p className="font-black text-slate-950">{risk.label}</p><Badge value={risk.severity} /></div>
                <p className="mt-2 text-sm font-medium leading-6 text-slate-600">{risk.detail}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          {/* Main Details */}
          <Card id="die-identity" className="scroll-mt-28">
            <CardHeader><h2 className="section-title">Die Identity</h2></CardHeader>
            <CardContent className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
              <DetailItem label="Die code" value={die.die_code} />
              <DetailItem label="Profile" value={profile} />
              <DetailItem label="Profile weight" value={die.aluminium_profiles?.section_weight_kg_per_m ? `${die.aluminium_profiles.section_weight_kg_per_m} kg/m` : null} />
              <DetailItem label="Die type" value={die.die_type} />
              <DetailItem label="Cavities" value={die.number_of_cavities} />
              <DetailItem label="Priority" value={die.priority_level} />
              <DetailItem label="Customer" value={customer} />
              <DetailItem label="Application" value={die.application_category} />
              <DetailItem label="End-use industry" value={die.end_use_industry} />
              <DetailItem label="Press compatibility" value={die.press_compatibility} />
            </CardContent>
          </Card>

          {/* Geometry */}
          <Card>
            <CardHeader><h2 className="section-title">Geometry & Design</h2></CardHeader>
            <CardContent className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
              <DetailItem label="Die diameter" value={die.die_diameter_mm ? `${die.die_diameter_mm} mm` : null} />
              <DetailItem label="Die thickness" value={die.die_thickness_mm ? `${die.die_thickness_mm} mm` : null} />
              <DetailItem label="Stack height" value={die.die_stack_height_mm ? `${die.die_stack_height_mm} mm` : null} />
              <DetailItem label="Backer diameter" value={die.backer_diameter_mm ? `${die.backer_diameter_mm} mm` : null} />
              <DetailItem label="Bolster diameter" value={die.bolster_diameter_mm ? `${die.bolster_diameter_mm} mm` : null} />
              <DetailItem label="Bearing length" value={die.bearing_length_mm ? `${die.bearing_length_mm} mm` : null} />
              <DetailItem label="Entry angle" value={die.entry_angle_degrees ? `${die.entry_angle_degrees}°` : null} />
              <DetailItem label="Relief angle" value={die.relief_angle_degrees ? `${die.relief_angle_degrees}°` : null} />
              <DetailItem label="Tongue ratio" value={die.tongue_ratio} />
              <DetailItem label="Extrusion ratio" value={die.extrusion_ratio} />
              <DetailItem label="CCD" value={die.ccd_mm ? `${die.ccd_mm} mm` : null} />
              <DetailItem label="Output per stroke" value={die.output_per_stroke_kg ? `${die.output_per_stroke_kg} kg` : null} />
            </CardContent>
          </Card>

          {/* Material */}
          <Card>
            <CardHeader><h2 className="section-title">Material & Manufacturing</h2></CardHeader>
            <CardContent className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
              <DetailItem label="Steel grade" value={die.die_steel_grade} />
              <DetailItem label="Manufacturer" value={die.die_manufacturer} />
              <DetailItem label="Die cost" value={die.die_cost ? formatCurrency(die.die_cost) : null} />
              <DetailItem label="Purchase date" value={formatDate(die.purchase_date)} />
              <DetailItem label="Manufacturing date" value={formatDate(die.manufacturing_date)} />
              <DetailItem label="Receipt date" value={formatDate(die.receipt_date)} />
              <DetailItem label="Heat treatment" value={die.heat_treatment_status} />
              <DetailItem label="Hardness before nitriding" value={die.hardness_before_nitriding} />
              <DetailItem label="Hardness after nitriding" value={die.hardness_after_nitriding} />
              <DetailItem label="HRC" value={die.hrc_value} />
              <DetailItem label="HV" value={die.hv_value} />
              <DetailItem label="Dimensional inspection" value={die.dimensional_inspection_status} />
            </CardContent>
          </Card>
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          <Card>
            <CardHeader><h2 className="section-title">Drawing</h2></CardHeader>
            <CardContent className="space-y-3">
              <DetailItem label="Revision" value={die.drawing_revision} />
              <DetailItem label="Approval" value={die.drawing_approval_status ? <Badge value={die.drawing_approval_status} /> : null} />
              {die.drawing_url ? <a href={die.drawing_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-black text-orange hover:bg-orange/5">Open Drawing</a> : <p className="text-sm text-slate-400">No drawing uploaded</p>}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><h2 className="section-title">Storage & Maintenance</h2></CardHeader>
            <CardContent className="space-y-3">
              <DetailItem label="Rack / location" value={die.rack_location} />
              <DetailItem label="Storage bin" value={die.storage_bin} />
              <DetailItem label="Performance grade" value={die.performance_grade ? <Badge value={die.performance_grade} /> : null} />
              <DetailItem label="Blocked reason" value={die.die_blocked_reason} />
              <DetailItem label="Retirement reason" value={die.die_retirement_reason} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader><h2 className="section-title">Connected Records</h2></CardHeader>
            <CardContent className="space-y-3">
              <Link href="/production/database" className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-orange/60"><span className="font-black text-slate-950">Production jobs</span><span className="rounded-full bg-aluminium px-3 py-1 text-xs font-black text-slate-700">{productionCount.count ?? 0}</span></Link>
              <Link href={`/profiles/${die.profile_id}`} className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-orange/60"><span className="font-black text-slate-950">Linked profile</span><span className="rounded-full bg-aluminium px-3 py-1 text-xs font-black text-slate-700">{profile}</span></Link>
            </CardContent>
          </Card>
        </div>
      </div>

      {!context.dealerId && (PRESS_PLANNING_ROLES as readonly string[]).includes(context.role) && <DieDwellHistory dieId={id} />}
      {/* Tabs for trials, corrections, nitriding, documents */}
      <DieDetailTabs
        trials={trialsResult.data ?? []}
        corrections={correctionsResult.data ?? []}
        nitridings={nitridingsResult.data ?? []}
        documents={documentsResult.data ?? []}
      />
      <Suspense fallback={<p role="status">Loading die run history...</p>}>
        <DieRunHistory dieId={id} search={search} />
      </Suspense>

      {/* Actions: Nitriding, Document Upload, Report Generation */}
      {can(context.role, "update", "dies") && (
        <div className="grid gap-6 lg:grid-cols-2">
          <DieNitridingForm context={context} dieId={id} />
          <TechnicalDocumentUpload entityType="die" entityId={id} />
        </div>
      )}

      <div className="flex gap-3">
        <GenerateReportButton entityType="die" entityId={id} />
      </div>

      <ReportDownloadList context={context} entityType="die" entityId={id} />

      <LocationGuidance key={`${context.companyId}:${context.userId}:${context.role}:${id}`} context={context} entityType="die" entityId={id} />
      <RevisionHistory context={context} entityType="die" entityId={id} />

      {/* Correction history text */}
      {die.correction_history && (
        <Card>
          <CardHeader><h2 className="section-title">Legacy Correction Notes</h2></CardHeader>
          <CardContent>
            <p className="whitespace-pre-wrap rounded-xl bg-aluminium/50 p-4 text-sm font-medium leading-6 text-slate-700">{die.correction_history}</p>
          </CardContent>
        </Card>
      )}
      {!context.dealerId ? <DiePerformancePanel metric={metricResult.data ?? null} showCost={showHealthCost} fallbackScore={healthFromStatus(die.die_status)} fallbackRecommendation={recommendationFromStatus(die.die_status)} /> : null}
      {!context.dealerId && ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "sales_manager", "sales", "viewer"].includes(context.role) ? <DieAvailabilityPanel dieId={id} role={context.role} today={getBusinessDateBoundaries().today} /> : null}
      {!context.dealerId && ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "sales_manager"].includes(context.role) ? <DieServicePanel dieId={id} today={getBusinessDateBoundaries().today} /> : null}
      {!context.dealerId && (SPC_READERS as readonly string[]).includes(context.role) ? <SpcDiePanel dieId={id} /> : null}
      {!context.dealerId && ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "sales_manager"].includes(context.role) ? <DieWeightPanel dieId={id} today={getBusinessDateBoundaries().today} /> : null}
      {!context.dealerId ? <RelatedWorkPanel kind="die" id={id} role={context.role} /> : null}
      {!context.dealerId ? <RecordMedia parentKind="die" parentId={id} /> : null}
      {!context.dealerId ? <RecordHistory entityType="die" entityId={id} /> : null}
    </div>
  );
}
