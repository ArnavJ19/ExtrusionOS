import { ModuleOverviewClient } from "@/components/modules/operations/module-overview-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import Link from "next/link";

export default async function AluminiumScrapPage() {
  const context = await getSessionContext();
  if (!can(context.role, "read", "foundry")) redirect("/dashboard");
  return <div className="space-y-4">
    {!context.dealerId ? <Link href="/production/metal-balance/foundry" className="inline-block text-sm font-semibold underline">Open monthly scrap and remelt reconciliation</Link> : null}
    <ModuleOverviewClient moduleKey="foundry_scrap" context={context} canCreate={can(context.role, "create", "foundry")} canUpdate={can(context.role, "update", "foundry")} />
  </div>;
}
