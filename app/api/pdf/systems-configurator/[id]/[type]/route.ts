import { documentVerificationLink } from "@/lib/pdf/verification";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getSessionContext } from "@/lib/auth";
import { buildSystemConfiguratorPdf, type SystemReportType } from "@/lib/pdf/systems-configurator-pdf";
import { loadCompanyLogo } from "@/lib/pdf/logo-loader-node";
import { getSystemQuoteReadiness } from "@/lib/systems-configurator/quote-readiness";
import { getErrorMessage } from "@/lib/utils/errors";
import { configurationReleaseResultSchema } from "@/lib/workflow/configuration-release";

const allowedTypes = new Set<SystemReportType>(["customer_quote", "cutting_list", "glass_list", "hardware_bom", "internal_costing", "production_sheet", "optimization_report"]);

function fileName(configurationNumber: string | null | undefined, type: string) {
  return `${configurationNumber || "system-configuration"}-${type}.pdf`.replace(/[^a-zA-Z0-9_.-]/g, "-");
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; type: string }> }) {
  try {
    const { id, type } = await params;
    if (!allowedTypes.has(type as SystemReportType)) return NextResponse.json({ error: "Unsupported report type" }, { status: 400 });

    const context = await getSessionContext();
    const canShowInternalCost = ["owner", "admin", "accounts"].includes(context.role);
    if (type === "internal_costing" && !canShowInternalCost) return NextResponse.json({ error: "Internal costing report is restricted" }, { status: 403 });

    const supabase = await createClient();
    const releaseBefore = await supabase.rpc("configuration_release_command", { p_command: "release.load", p_payload: { configuration_id: id } });
    if (releaseBefore.error) throw releaseBefore.error;
    const releaseState = configurationReleaseResultSchema.parse(releaseBefore.data);
    if (releaseState.kind !== "release_state") throw new Error("Configuration release evidence is unavailable");
    const [companyResult, settingsResult, configurationResult, profileCutsResult, glassCutsResult, beadingCutsResult, hardwareBomResult, materialSummaryResult, optimizationRunResult] = await Promise.all([
      supabase.from("companies").select("name, legal_name, logo_url, gst_number, billing_address, city, state, pincode, phone, email").eq("id", context.companyId).single(),
      supabase.from("company_settings_authorized").select("default_quote_terms, default_terms_and_conditions, default_payment_terms, default_delivery_terms, bank_details, default_bank_details").eq("company_id", context.companyId).maybeSingle(),
      supabase.from("system_configurations_authorized").select("id, company_id, customer_id, series_id, width_mm, height_mm, no_of_panels, glass_type, created_at, updated_at, configuration_number, project_name, quote_id, system_type, template_id, design_reference, location_label, quantity, measurement_type, view_direction, panel_layout_json, options_json, finish_id, glass_id, status, subtotal, gst_percent, gst_amount, grand_total, margin_percent, internal_cost, selling_price, customers(customer_name, company_name, gst_number, billing_address, shipping_address), system_series(series_code, series_name), glass_items:glass_items_authorized(glass_code, glass_name), finish_options:finish_options_authorized(finish_code, finish_name)").eq("id", id).eq("company_id", context.companyId).single(),
      supabase.from("system_profile_cuts").select("id, company_id, configuration_id, profile_id, component_role, profile_code, cut_length_mm, quantity, total_length_m, section_weight_kg_per_m, total_weight_kg, angle_left, angle_right, stock_length_mm, wastage_percent, remarks, sort_order, created_at").eq("company_id", context.companyId).eq("configuration_id", id).order("profile_code", { ascending: true }).order("sort_order", { ascending: true }),
      supabase.from("system_glass_cuts_authorized").select("id, company_id, configuration_id, glass_id, panel_index, glass_label, width_mm, height_mm, quantity, area_sqft, glass_type, rate, amount, remarks, created_at").eq("company_id", context.companyId).eq("configuration_id", id).order("panel_index", { ascending: true }),
      supabase.from("system_beading_cuts").select("id, company_id, configuration_id, profile_id, panel_index, bead_position, cut_length_mm, quantity, total_length_m, remarks, created_at").eq("company_id", context.companyId).eq("configuration_id", id).order("panel_index", { ascending: true }),
      supabase.from("system_hardware_bom_authorized").select("id, company_id, configuration_id, item_code, item_name, hardware_category, quantity, unit, rate, amount, remarks, created_at").eq("company_id", context.companyId).eq("configuration_id", id).order("hardware_category", { ascending: true }),
      supabase.from("system_material_summary_authorized").select("id, company_id, configuration_id, material_type, item_code, item_name, quantity, unit, total_weight_kg, total_length_m, rate, amount, created_at").eq("company_id", context.companyId).eq("configuration_id", id).order("material_type", { ascending: true }),
      supabase.from("profile_optimization_runs").select("id, company_id, configuration_id, run_number, stock_length_mm, optimized_output_json, total_stock_bars, total_used_length_mm, total_waste_mm, waste_percent, created_at").eq("company_id", context.companyId).eq("configuration_id", id).order("run_number", { ascending: false }).limit(1).maybeSingle()
    ]);

    if (companyResult.error || !companyResult.data) return NextResponse.json({ error: "Company not found" }, { status: 404 });
    if (configurationResult.error || !configurationResult.data) return NextResponse.json({ error: "Configuration not found" }, { status: 404 });
    for (const result of [settingsResult, profileCutsResult, glassCutsResult, beadingCutsResult, hardwareBomResult, materialSummaryResult, optimizationRunResult]) {
      if (result.error) return NextResponse.json({ error: getErrorMessage(result.error) }, { status: 500 });
    }

    if (type === "customer_quote") {
      const readiness = getSystemQuoteReadiness(configurationResult.data, profileCutsResult.data ?? [], true);
      if (!readiness.ready) return NextResponse.json({ error: readiness.reason ?? "Configuration is not ready for customer quote PDF." }, { status: 409 });
    }
    const signoff = type !== "customer_quote" && configurationResult.data.template_id
      ? await supabase.rpc("configurator_engineering_command", { p_command: "signoff", p_payload: { template_id: configurationResult.data.template_id } })
      : null;
    if (signoff?.error && signoff.error.code !== "PGRST202") throw signoff.error;
    const formula = signoff?.data?.signoff ? { version: signoff.data.version, drawing: signoff.data.signoff.drawing_reference, sample: signoff.data.signoff.sample_reference } : undefined;

    const releaseAfter = await supabase.rpc("configuration_release_command", { p_command: "release.load", p_payload: { configuration_id: id } });
    if (releaseAfter.error) throw releaseAfter.error;
    const currentRelease = configurationReleaseResultSchema.parse(releaseAfter.data);
    if (currentRelease.kind !== "release_state" || currentRelease.current_rules_revision !== releaseState.current_rules_revision
      || currentRelease.current_output_revision !== releaseState.current_output_revision || currentRelease.latest?.id !== releaseState.latest?.id
      || currentRelease.status !== releaseState.status) {
      return NextResponse.json({ error: "Configurator sources changed while preparing this document. Reload and generate it again." }, { status: 409 });
    }
    const bytes = await buildSystemConfiguratorPdf({
      company: companyResult.data,
      settings: settingsResult.data,
      configuration: configurationResult.data,
      profileCuts: profileCutsResult.data ?? [],
      glassCuts: glassCutsResult.data ?? [],
      beadingCuts: beadingCutsResult.data ?? [],
      hardwareBom: hardwareBomResult.data ?? [],
      materialSummary: materialSummaryResult.data ?? [],
      optimizationRun: optimizationRunResult.data,
      reportType: type as SystemReportType,
      canShowInternalCost,
      releaseEvidence: { status: currentRelease.status, snapshotId: currentRelease.latest?.id ?? null, reasons: currentRelease.unresolved_reasons, formula },
      verificationHref: type === "customer_quote" && configurationResult.data.updated_at
        ? documentVerificationLink(["system-quote", context.companyId, id, Math.floor(Date.parse(configurationResult.data.updated_at) / 1000)]) : null,
      logo: await loadCompanyLogo(companyResult.data.logo_url)
    });

    return new NextResponse(Buffer.from(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Cache-Control": "private, no-store",
        "Content-Disposition": `inline; filename="${fileName(configurationResult.data.configuration_number, type)}"`
      }
    });
  } catch (error) {
    return NextResponse.json({ error: getErrorMessage(error, "Could not generate system report PDF") }, { status: 500 });
  }
}
