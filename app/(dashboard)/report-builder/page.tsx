import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ReportBuilderClient } from "@/components/modules/report-builder-client";
import { PageHeader } from "@/components/layout/page-header";
import { ModuleDisabled } from "@/components/ui/module-disabled";
import { getSessionContext } from "@/lib/auth";
import { getFeatureFlagsForCompany, isFeatureEnabled } from "@/lib/enterprise/features";
import { createClient } from "@/lib/supabase/server";

export default async function ReportBuilderPage() {
  const context = await getSessionContext();
  if (!["owner", "admin", "sales_manager", "accounts"].includes(context.role)) redirect("/dashboard");

  const supabase = await createClient();
  const flags = await getFeatureFlagsForCompany(supabase, context.companyId);
  if (!isFeatureEnabled(flags, "report_builder")) return <ModuleDisabled moduleName="report_builder" title="Report Builder" />;

  return <Suspense fallback={<div className="space-y-3">
    <PageHeader title="Report Builder" description="Build reusable reports and export records for review." />
    <p role="status" className="rounded-xl border bg-white p-4 text-sm">Loading saved reports...</p>
  </div>}><SavedReportWorkspace /></Suspense>;
}

async function SavedReportWorkspace() {
  const context = await getSessionContext();
  const supabase = await createClient();
  const [reportsResult, companyResult] = await Promise.all([
    supabase
      .from("saved_reports")
      .select("id, report_name, data_source, visibility, created_at, config_json")
      .eq("company_id", context.companyId)
      .order("created_at", { ascending: false })
      .limit(30),
    supabase.from("companies").select("logo_url").eq("id", context.companyId).maybeSingle()
  ]);

  return <ReportBuilderClient companyId={context.companyId} companyName={context.companyName} companyLogoUrl={companyResult.data?.logo_url ?? null} preparedBy={context.fullName ?? null} role={context.role} initialReports={(reportsResult.data ?? []) as any[]} />;
}
