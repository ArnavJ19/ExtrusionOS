import { profileSummaries } from "@/lib/data/record-reads";
import { PageHeader } from "@/components/layout/page-header";
import { SystemsLibraryManager } from "@/components/modules/systems-configurator/library-manager";
import { createClient } from "@/lib/supabase/server";
import { getSystemsConfiguratorContext } from "@/lib/systems-configurator/access";

export default async function SystemLibrariesPage() {
  const context = await getSystemsConfiguratorContext("read");
  const supabase = await createClient();
  const canManage = ["owner", "admin", "sales_manager"].includes(context.role);

  const [series, profiles, systemProfiles, hardwareItems, glassItems, finishOptions, vendors] = await Promise.all([
    supabase.from("system_series").select("id, company_id, series_code, series_name, system_type, description, is_active, created_at, default_alloy, default_temper, default_finish, stock_length_mm, wastage_percent_default, updated_at, created_by").eq("company_id", context.companyId).order("created_at", { ascending: false }).limit(50),
    profileSummaries(supabase, context.companyId).eq("is_active", true).order("profile_code", { ascending: true }).limit(200),
    supabase.from("system_profiles").select("id, company_id, series_id, profile_id, component_role, display_name, description, is_required, default_quantity_formula, default_length_formula, deduction_mm, addition_mm, applies_to_system_types, sort_order, is_active, created_at, updated_at, system_series(series_code, series_name), aluminium_profiles(profile_code, profile_name, section_weight_kg_per_m)").eq("company_id", context.companyId).order("sort_order", { ascending: true }).limit(100),
    supabase.from("hardware_items_authorized").select("id, company_id, item_code, item_name, hardware_category, description, unit, default_rate, brand, finish, image_url, is_active, created_at, updated_at").eq("company_id", context.companyId).order("created_at", { ascending: false }).limit(50),
    supabase.from("glass_items_authorized").select("id, company_id, glass_code, glass_name, glass_type, thickness_mm, composition, rate_per_sqft, rate_per_sqm, is_active, created_at, updated_at").eq("company_id", context.companyId).order("created_at", { ascending: false }).limit(50),
    supabase.from("finish_options_authorized").select("id, company_id, finish_code, finish_name, finish_type, color_code, rate_type, rate, vendor_id, is_active, created_at, updated_at").eq("company_id", context.companyId).order("created_at", { ascending: false }).limit(50),
    supabase.from("vendors").select("id, vendor_name").eq("company_id", context.companyId).eq("is_active", true).order("vendor_name", { ascending: true }).limit(100)
  ]);

  return (
    <div className="space-y-6">
      <PageHeader title="Configurator Libraries" description="Set up system series, profile roles, hardware, glass, finish options, accessories, and rates for the rule engine." />
      <SystemsLibraryManager
        canManage={canManage}
        series={series.data ?? []}
        profiles={profiles.data ?? []}
        systemProfiles={systemProfiles.data ?? []}
        hardwareItems={hardwareItems.data ?? []}
        glassItems={glassItems.data ?? []}
        finishOptions={finishOptions.data ?? []}
        vendors={vendors.data ?? []}
      />
    </div>
  );
}
