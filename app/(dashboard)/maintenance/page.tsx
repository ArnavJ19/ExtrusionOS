import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { ErpControlPanel } from "@/components/modules/erp-control-panel";
import { MaintenanceWorkspaceClient } from "@/components/modules/maintenance/maintenance-workspace-client";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { maintenanceControls } from "@/lib/workflow/erp-control-panels";
import Link from "next/link";
import { PmPanel } from "@/components/modules/press/pm-panel";

export default async function MaintenancePage() {
  // Access follows the maintenance tables' RLS (owner, admin, production manager), as before.
  const context = await getSessionContext();
  const controls = await maintenanceControls(await createClient(), context);
  return (
    <div className="space-y-6">
      <MaintenanceWorkspaceClient canReverseSpareUsage={context.role === "owner" || context.role === "admin"}>
      {!context.dealerId ? <nav aria-label="Maintenance" className="flex flex-wrap gap-2">
        <Link href="/maintenance/work-orders" className="inline-flex min-h-10 items-center rounded-xl bg-neutral-950 px-3 text-sm font-semibold text-white">Work orders</Link>
        <Link href="/maintenance/reliability" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 text-sm font-semibold">Reliability and condition rules</Link>
      </nav> : null}
      {!context.dealerId ? <PmPanel today={getBusinessDateBoundaries().today} /> : null}
      </MaintenanceWorkspaceClient>
      <ErpControlPanel title="Maintenance completion and sign-off" actions={controls} />
    </div>
  );
}
