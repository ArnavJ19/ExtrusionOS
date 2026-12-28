"use server";

import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { companyLogo, loadCompanyLogo } from "@/lib/pdf/logo-loader-node";
import { buildDieTechnicalSheetPdf } from "@/lib/reports/pcda/die-technical-sheet";
import { buildProfileTechnicalSheetPdf } from "@/lib/reports/pcda/profile-technical-sheet";
import { buildCustomerSafeReportModel } from "@/lib/reports/pcda/customer-report";
import { generateCSV, generateExcel, generatePDF, storeReport, type GeneratedReportFile } from "@/lib/reports/pcda/generator";
import { checkReportReadiness } from "@/lib/reports/pcda/readiness";
import { getReportTemplate, type ReportTemplateKey } from "@/lib/reports/pcda/templates";
import { getErrorMessage } from "@/lib/utils/errors";

export type ReportFormat = "pdf" | "csv" | "excel";

const PROFITABILITY_ROLES = new Set(["owner", "admin", "accounts"]);
const DOWNLOADABLE_RECORD_RESOURCES = {
  quote: "quotes",
  order: "orders",
  profile: "profiles",
  die: "dies",
  production_job: "production",
  quality_inspection: "quality",
  dispatch: "dispatches",
} as const;

function canGenerateTemplate(role: string, templateKey: ReportTemplateKey): boolean {
  const template = getReportTemplate(templateKey);
  if (!template) return false;
  if (templateKey === "profitability") return PROFITABILITY_ROLES.has(role);
  return template.roles.includes(role);
}

async function fileForFormat(format: ReportFormat, model: Awaited<ReturnType<typeof buildCustomerSafeReportModel>>, logo: () => Promise<Uint8Array | null>): Promise<GeneratedReportFile> {
  if (format === "csv") return generateCSV(model);
  if (format === "excel") return generateExcel(model);
  return generatePDF(model, undefined, { logo: await logo() });
}

export async function generateReport(
  templateKey: ReportTemplateKey,
  recordId: string,
  format: ReportFormat = "pdf"
): Promise<{ success: boolean; storagePath?: string; downloadUrl?: string; error?: string; missingFields?: string[] }> {
  try {
    const context = await getSessionContext();
    const supabase = await createClient();
    const template = getReportTemplate(templateKey);
    if (!template) return { success: false, error: "Unknown report template" };
    if (!canGenerateTemplate(context.role, templateKey)) return { success: false, error: "You do not have permission to generate this report." };
    if (format === "csv" && !template.supportsCsv) return { success: false, error: "This template does not support CSV export." };
    if (format === "excel" && !template.supportsExcel) return { success: false, error: "This template does not support Excel export." };

    const readiness = await checkReportReadiness(templateKey, recordId, context.companyId, supabase);
    if (!readiness.ready) {
      return { success: false, error: "Report is not ready to generate.", missingFields: readiness.missingFields };
    }

    const model = await buildCustomerSafeReportModel(templateKey, recordId, context.companyId);
    const file = await fileForFormat(format, model, () => companyLogo(supabase, context.companyId));
    const safeRecordNumber = model.header.recordNumber.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "") || recordId;
    const reportVersion = `${Date.now()}-${crypto.randomUUID()}`;
    const storagePath = `${context.companyId}/reports/${template.recordType}/${recordId}/${reportVersion}-${templateKey}-${safeRecordNumber}.${file.extension}`;

    await storeReport(supabase, file, storagePath);

    const { error: reportInsertError } = await supabase.from("technical_reports").insert({
      company_id: context.companyId,
      template_key: templateKey,
      record_type: template.recordType,
      record_id: recordId,
      record_number: model.header.recordNumber,
      revision_number: Number(model.header.revisionNumber) || 1,
      storage_path: storagePath,
      generated_by: context.userId
    });
    if (reportInsertError) {
      throw new Error(`Could not save report history: ${reportInsertError.message}`);
    }

    const signed = await supabase.storage.from("reports").createSignedUrl(storagePath, 60 * 10);
    if (signed.error || !signed.data?.signedUrl) {
      throw new Error(`Could not create report download: ${signed.error?.message ?? "Signed URL unavailable"}`);
    }
    return { success: true, storagePath, downloadUrl: signed.data.signedUrl };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Report generation failed") };
  }
}

export async function getReportDownloadUrl(
  reportId: string
): Promise<{ success: boolean; downloadUrl?: string; error?: string }> {
  try {
    const context = await getSessionContext();
    const supabase = await createClient();
    const { data: report, error } = await supabase
      .from("technical_reports")
      .select("id, template_key, record_type, storage_path")
      .eq("id", reportId)
      .eq("company_id", context.companyId)
      .single();

    if (error || !report) {
      return { success: false, error: "Report not found." };
    }
    const template = getReportTemplate(report.template_key);
    if (!template || !canGenerateTemplate(context.role, template.key)) {
      return { success: false, error: "You do not have permission to download this report." };
    }

    const resource = DOWNLOADABLE_RECORD_RESOURCES[
      report.record_type as keyof typeof DOWNLOADABLE_RECORD_RESOURCES
    ];
    if (resource && !can(context.role, "read", resource)) {
      return { success: false, error: "You do not have permission to download this report." };
    }
    if (!report.storage_path.startsWith(`${context.companyId}/`)) {
      return { success: false, error: "Invalid report storage path." };
    }

    const signed = await supabase.storage.from("reports").createSignedUrl(report.storage_path, 60 * 10);
    if (signed.error || !signed.data?.signedUrl) {
      return { success: false, error: signed.error?.message ?? "Could not create download link." };
    }
    return { success: true, downloadUrl: signed.data.signedUrl };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not download report") };
  }
}

/**
 * Generate a die technical sheet PDF and store it in Supabase Storage.
 * Returns the storage path for download.
 */
export async function generateDieTechnicalSheet(dieId: string): Promise<{ success: boolean; storagePath?: string; error?: string }> {
  const context = await getSessionContext();
  if (!canGenerateTemplate(context.role, "die_technical")) return { success: false, error: "You do not have permission to generate this report." };
  const supabase = await createClient();

  const { data: die, error: dieError } = await supabase
    .from("dies")
    .select("id, company_id, die_number, profile_id, ownership_type, die_status, total_production_kg, total_runs, last_used_date, die_manufacturer, die_cost, notes, die_code, die_type, number_of_cavities, application_category, priority_level, die_diameter_mm, die_thickness_mm, bearing_length_mm, tongue_ratio, extrusion_ratio, ccd_mm, output_per_stroke_kg, die_steel_grade, heat_treatment_status, hrc_value, hv_value, average_recovery_percent, performance_grade, aluminium_profiles!dies_profile_id_fkey(profile_code, profile_name, section_weight_kg_per_m), customers(customer_name, company_name)")
    .eq("id", dieId)
    .eq("company_id", context.companyId)
    .single();

  if (dieError || !die) return { success: false, error: "Die not found" };

  const { data: company } = await supabase.from("companies").select("name, gst_number, logo_url").eq("id", context.companyId).single();

  const [trialsResult, correctionsResult, nitridingsResult] = await Promise.all([
    supabase.from("die_trials").select("id, company_id, die_id, trial_date, trial_result, output_quality, dimensional_status, surface_status, correction_required, remarks, quench_method").eq("company_id", context.companyId).eq("die_id", dieId).order("trial_date", { ascending: false }).limit(20),
    supabase.from("die_corrections").select("id, company_id, die_id, correction_date, correction_reason, correction_vendor, cost, result_status, notes").eq("company_id", context.companyId).eq("die_id", dieId).order("correction_date", { ascending: false }).limit(20),
    supabase.from("die_nitriding_history").select("id, company_id, die_id, nitriding_cycle_number, nitriding_vendor, nitriding_date, nitriding_process_type, nitriding_temperature_c, nitriding_duration_hours, case_depth_mm, surface_hardness, next_nitriding_due_date, status, notes").eq("company_id", context.companyId).eq("die_id", dieId).order("nitriding_date", { ascending: false }).limit(20),
  ]);

  const pdfBytes = await buildDieTechnicalSheetPdf({
    company: { name: company?.name ?? "Company", gst_number: company?.gst_number ?? undefined },
    die,
    profile: die.aluminium_profiles as unknown as { profile_code?: string; profile_name?: string; section_weight_kg_per_m?: number },
    customer: die.customers as unknown as { customer_name?: string; company_name?: string },
    trials: trialsResult.data ?? [],
    corrections: correctionsResult.data ?? [],
    nitridings: nitridingsResult.data ?? [],
    generatedBy: context.fullName ?? context.email ?? "System",
    logo: await loadCompanyLogo(company?.logo_url)
  });

  // Store in Supabase Storage
  const storagePath = `${context.companyId}/reports/die/${dieId}/${die.die_number}-technical-sheet.pdf`;
  const { error: uploadError } = await supabase.storage
    .from("reports")
    .upload(storagePath, pdfBytes, { contentType: "application/pdf", upsert: true });

  if (uploadError) return { success: false, error: `Upload failed: ${uploadError.message}` };

  // Record in technical_reports table
  await supabase.from("technical_reports").insert({
    company_id: context.companyId,
    template_key: "die_technical",
    record_type: "die",
    record_id: dieId,
    record_number: die.die_number,
    storage_path: storagePath,
    generated_by: context.userId
  });

  return { success: true, storagePath };
}

/**
 * Generate a profile technical sheet PDF and store it in Supabase Storage.
 */
export async function generateProfileTechnicalSheet(profileId: string): Promise<{ success: boolean; storagePath?: string; error?: string }> {
  const context = await getSessionContext();
  if (!canGenerateTemplate(context.role, "profile_technical")) return { success: false, error: "You do not have permission to generate this report." };
  const supabase = await createClient();

  const { data: profile, error: profileError } = await supabase
    .from("aluminium_profiles")
    .select("id, company_id, profile_code, profile_name, application_category, section_weight_kg_per_m, alloy, temper, standard_length_m, notes, is_active, section_number, system_type, approval_status, circumscribing_circle_diameter_mm, nominal_wall_thickness_mm, min_wall_thickness_mm, max_wall_thickness_mm, profile_classification, number_of_voids, complexity_rating, actual_weight_kg_per_m, weight_tolerance_percent, scrap_factor_percent, recovery_target_percent, min_acceptable_recovery_percent, tensile_strength_mpa, yield_strength_mpa, elongation_percent, recommended_press, billet_alloy, billet_temperature_range, ram_speed_range, exit_temperature_range, quench_method, mill_finish_allowed, powder_coating_allowed, anodizing_allowed, coating_thickness_microns, anodizing_micron_requirement, section_code, primary_die:dies!aluminium_profiles_primary_die_id_fkey(die_number, die_status), backup_die:dies!aluminium_profiles_backup_die_id_fkey(die_number, die_status)")
    .eq("id", profileId)
    .eq("company_id", context.companyId)
    .single();

  if (profileError || !profile) return { success: false, error: "Profile not found" };

  const { data: company } = await supabase.from("companies").select("name, gst_number, logo_url").eq("id", context.companyId).single();

  const pdfBytes = await buildProfileTechnicalSheetPdf({
    company: { name: company?.name ?? "Company", gst_number: company?.gst_number ?? undefined },
    profile,
    primaryDie: profile.primary_die as any,
    backupDie: profile.backup_die as any,
    generatedBy: context.fullName ?? context.email ?? "System",
    logo: await loadCompanyLogo(company?.logo_url)
  });

  const storagePath = `${context.companyId}/reports/profile/${profileId}/${profile.profile_code}-technical-sheet.pdf`;
  const { error: uploadError } = await supabase.storage
    .from("reports")
    .upload(storagePath, pdfBytes, { contentType: "application/pdf", upsert: true });

  if (uploadError) return { success: false, error: `Upload failed: ${uploadError.message}` };

  await supabase.from("technical_reports").insert({
    company_id: context.companyId,
    template_key: "profile_technical",
    record_type: "profile",
    record_id: profileId,
    record_number: profile.profile_code,
    storage_path: storagePath,
    generated_by: context.userId
  });

  return { success: true, storagePath };
}
