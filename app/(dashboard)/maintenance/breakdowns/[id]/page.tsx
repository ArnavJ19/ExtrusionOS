import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { MaintenanceWorkspaceClient } from "@/components/modules/maintenance/maintenance-workspace-client";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { createClient } from "@/lib/supabase/server";

export default async function MaintenanceBreakdownPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const context = await getSessionContext();
  if (!z.string().uuid().safeParse(id).success || context.dealerId || !hasRouteAccess("/maintenance", context.role)) notFound();
  const db = await createClient();
  const record = await db.from("breakdown_logs").select("id").eq("company_id", context.companyId).eq("id", id).maybeSingle();
  if (record.error) throw Error("Could not load the breakdown. Try again.");
  if (!record.data) notFound();
  return <div className="space-y-4">
    <Link href="/maintenance" className="text-sm font-semibold underline">All maintenance records</Link>
    <MaintenanceWorkspaceClient breakdownId={id} canReverseSpareUsage={context.role === "owner" || context.role === "admin"} />
  </div>;
}
