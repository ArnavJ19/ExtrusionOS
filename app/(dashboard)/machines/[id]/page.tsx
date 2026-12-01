import { RecordDetailClient } from "@/components/modules/operations/record-detail-client";
import { RecordHistory } from "@/components/modules/fs-batch4/record-history";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ErpControlPanel } from "@/components/modules/erp-control-panel";
import { machineControls } from "@/lib/workflow/erp-control-panels";
import { RelatedWorkPanel } from "@/components/modules/home-work/related-work-panel";
import { MachinePerformance, type MachinePerformanceData } from "@/components/modules/press/machine-performance";
import { ASSET_MANAGERS } from "@/lib/press/asset-performance";

export default async function MachineDetailPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const context = await getSessionContext();
  if (!can(context.role, "read", "machine_maintenance")) redirect("/dashboard");
  const supabase = await createClient();
  const [controls, performance] = await Promise.all([
    machineControls(supabase, context, params.id),
    !context.dealerId && ASSET_MANAGERS.includes(context.role)
      ? supabase.rpc("fs_asset_performance", { p_command: "machine", p_payload: { machine_id: params.id } }) : null,
  ]);
  return <div className="space-y-6">
    <RecordDetailClient moduleKey="machines" recordId={params.id} context={context} canEdit={can(context.role, "update", "machine_maintenance")} />
    <ErpControlPanel title="Return to service" actions={controls} />
    {performance?.data ? <MachinePerformance data={performance.data as MachinePerformanceData} /> : performance?.error ? <p role="alert" className="text-sm text-slate-600">Machine performance could not be loaded.</p> : null}
    {!context.dealerId ? <RelatedWorkPanel kind="machine" id={params.id} role={context.role} /> : null}
    {!context.dealerId ? <RecordHistory entityType="machine" entityId={params.id} /> : null}
  </div>;
}
