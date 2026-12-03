import { RecordFormClient } from "@/components/modules/operations/record-form-client";
import { WorkRequirementsPanel } from "@/components/modules/orders/work-requirements-panel";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { canRunErpControl } from "@/lib/workflow/erp-control-roles";

export default async function EditQualityInspectionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const context = await getSessionContext();
  const mayEditQuality = can(context.role, "update", "quality");
  const mayInspectStock = canRunErpControl(context.role, "stock_qc_release");
  if (context.dealerId || (!mayEditQuality && !mayInspectStock)) redirect(`/quality/${id}`);
  const db = await createClient();
  const { data, error } = await db.from("quality_inspections").select("status, profile_stock_batch_id")
    .eq("company_id", context.companyId).eq("id", id).maybeSingle();
  if (error) throw new Error("The inspection could not be loaded. Refresh before reviewing it.");
  if (!data) notFound();
  if (data.status !== "pending" || (data.profile_stock_batch_id ? !mayInspectStock : !mayEditQuality)) redirect(`/quality/${id}`);
  // NOV-095: the customer's quality requirements sit beside the inspection result being recorded.
  return <div className="space-y-6">
    {!data.profile_stock_batch_id ? <WorkRequirementsPanel companyId={context.companyId} role={context.role} stage="quality" source={{ type: "quality_inspection", id }} /> : null}
    <RecordFormClient moduleKey="quality" context={context} recordId={id} />
  </div>;
}
