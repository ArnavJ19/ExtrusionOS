import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { MaintenanceWorkspaceClient } from "@/components/modules/maintenance/maintenance-workspace-client";
import { RecordHistory } from "@/components/modules/shared/record-history";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { createClient } from "@/lib/supabase/server";
import { entityLink } from "@/lib/entities/registry";

export default async function MaintenanceBreakdownPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const context = await getSessionContext();
  if (!z.string().guid().safeParse(id).success || context.dealerId || !hasRouteAccess("/maintenance", context.role)) notFound();
  const db = await createClient();
  const record = await db.from("breakdown_logs").select("id,machine_id").eq("company_id", context.companyId).eq("id", id).maybeSingle();
  if (record.error) throw Error("Could not load the breakdown. Try again.");
  if (!record.data) notFound();
  const machine = entityLink("machine", record.data.machine_id);
  const machineExists = machine && (await db.from("machines").select("id").eq("company_id", context.companyId).eq("id", record.data.machine_id).maybeSingle()).data;
  return <div className="space-y-4">
    <nav aria-label="Maintenance links" className="flex flex-wrap gap-4">
      <Link href="/maintenance" className="text-sm font-semibold underline">All maintenance records</Link>
      {machine && machineExists && hasRouteAccess(machine.href, context.role) ? <Link href={machine.href} className="text-sm font-semibold underline">Open machine record</Link> : null}
    </nav>
    <RecordHistory type="breakdown_logs" id={id} />
    <MaintenanceWorkspaceClient breakdownId={id} canReverseSpareUsage={context.role === "owner" || context.role === "admin"} />
  </div>;
}
