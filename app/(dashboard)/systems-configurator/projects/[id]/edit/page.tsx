import { PageHeader } from "@/components/layout/page-header";
import { ConfiguratorForm } from "@/components/modules/systems-configurator/configurator-form";
import { createClient } from "@/lib/supabase/server";
import { customerIdentities } from "@/lib/data/record-reads";
import { getSystemsConfiguratorContext } from "@/lib/systems-configurator/access";
import { updateSystemConfigurationDraft } from "@/lib/systems-configurator/actions";
import { loadCompleteSystemProfileSeries } from "@/lib/systems-configurator/profile-library";

export default async function EditSystemProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const context = await getSystemsConfiguratorContext("update");
  const supabase = await createClient();
  const { data: configuration, error } = await supabase
    .from("system_configurations_authorized")
    .select("id, company_id, customer_id, series_id, width_mm, height_mm, no_of_panels, finish_type, glass_type, created_at, created_by, configuration_number, project_name, quote_id, order_id, system_type, template_id, design_reference, location_label, quantity, measurement_type, view_direction, panel_layout_json, options_json, finish_id, glass_id, status, subtotal, gst_percent, gst_amount, grand_total, margin_percent, internal_cost, selling_price, notes, updated_at")
    .eq("id", id)
    .eq("company_id", context.companyId)
    .single();

  if (error || !configuration) {
    return <PageHeader title="Configuration Not Found" description="The requested system configuration does not exist or is outside your company workspace." />;
  }

  if (configuration.order_id || configuration.quote_id || ["in_production", "converted_to_order"].includes(configuration.status)) {
    return <PageHeader title="Configuration Locked" description="This configuration is linked to a quote or production order. Create a new configuration for revisions so the approved documents and production outputs remain consistent." />;
  }

  const [customers, series, selectedSeries, templates, systemProfiles, hardwareItems, glassItems, finishOptions] = await Promise.all([
    customerIdentities(supabase, context.companyId).order("customer_name", { ascending: true }).limit(200),
    supabase.from("system_series").select("id, series_code, series_name, system_type, stock_length_mm, is_active").eq("company_id", context.companyId).order("series_code", { ascending: true }).limit(200),
    configuration.series_id
      ? supabase.from("system_series").select("id, series_code, series_name, system_type, stock_length_mm, is_active").eq("company_id", context.companyId).eq("id", configuration.series_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase.from("system_templates_authorized").select("id, template_code, template_name, system_type, series_id, is_default, is_active, formula_json").eq("company_id", context.companyId).order("is_default", { ascending: false }).limit(200),
    loadCompleteSystemProfileSeries(supabase, context.companyId, configuration.series_id ?? ""),
    supabase.from("hardware_items_authorized").select("id, item_code, item_name, hardware_category, default_rate, unit, is_active").eq("company_id", context.companyId).order("item_code", { ascending: true }).limit(300),
    supabase.from("glass_items_authorized").select("id, glass_code, glass_name, glass_type, thickness_mm, rate_per_sqft, rate_per_sqm, is_active").eq("company_id", context.companyId).order("glass_code", { ascending: true }).limit(200),
    supabase.from("finish_options_authorized").select("id, finish_code, finish_name, finish_type, color_code, rate, is_active").eq("company_id", context.companyId).order("finish_code", { ascending: true }).limit(200)
  ]);
  const availableSeries = [...(series.data ?? [])];
  const selectedSeriesRow = selectedSeries.data;
  if (selectedSeriesRow && !availableSeries.some((item) => item.id === selectedSeriesRow.id)) availableSeries.unshift(selectedSeriesRow);
  const updateAction = updateSystemConfigurationDraft.bind(null, id);

  return (
    <div className="space-y-6">
      <PageHeader title="Edit Configuration" description="Update dimensions, system layout, selected libraries, and project details. Saving resets stale calculations so the configuration can be recalculated." />
      <ConfiguratorForm
        customers={customers.data ?? []}
        series={availableSeries}
        templates={templates.data ?? []}
        systemProfiles={systemProfiles}
        hardwareItems={hardwareItems.data ?? []}
        glassItems={glassItems.data ?? []}
        finishOptions={finishOptions.data ?? []}
        initialConfiguration={configuration}
        action={updateAction}
        submitLabel="Update Draft"
      />
    </div>
  );
}
