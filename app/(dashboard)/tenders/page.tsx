import { redirect } from "next/navigation";
import Link from "next/link";
import { TendersClient } from "@/components/modules/tenders-client";
import { ModuleDisabled } from "@/components/ui/module-disabled";
import { getSessionContext } from "@/lib/auth";
import { getFeatureFlagsForCompany, isFeatureEnabled } from "@/lib/enterprise/features";
import { createClient } from "@/lib/supabase/server";

export default async function TendersPage() {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "sales_manager"].includes(context.role)) redirect("/dashboard");

  const supabase = await createClient();
  const flags = await getFeatureFlagsForCompany(supabase, context.companyId);
  if (!isFeatureEnabled(flags, "tender_management")) return <ModuleDisabled moduleName="tender_management" title="Tender Management" />;

  const tendersResult = await supabase
    .from("tenders")
    .select("id, tender_number, tender_title, issuing_authority, sector, tender_url, publish_date, submission_deadline, estimated_value, emd_amount, emd_status, document_fee, bid_value, status, technical_status, commercial_status, competitor_notes, assigned_to, result_date, converted_order_id, notes, created_at")
    .eq("company_id", context.companyId)
    .order("submission_deadline", { ascending: true })
    .limit(10);

  if (tendersResult.error) throw new Error("Could not load tenders.");
  return <div className="space-y-4">
    <Link className="inline-flex min-h-11 items-center font-semibold underline" href="/tenders/links">Search tenders and link quotations or orders</Link>
    <TendersClient initialTenders={tendersResult.data ?? []} canCreate />
  </div>;
}
