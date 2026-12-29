import { ModuleWorkflows } from "@/components/modules/home-work/module-workflows";
import { ModuleOverviewClient } from "@/components/modules/operations/module-overview-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import Link from "next/link";
import { OperationalWorkLinks } from "@/components/modules/shared/operational-work-links";

export default async function VendorsPage() {
  const context = await getSessionContext();
  if (!can(context.role, "read", "vendors")) redirect("/dashboard");
  return <><ModuleOverviewClient moduleKey="vendors" context={context} canCreate={can(context.role, "create", "vendors")}><OperationalWorkLinks area="vendors" role={context.role} dealer={!!context.dealerId}/>{!context.dealerId && ["owner","admin","accounts"].includes(context.role) ? <Link className="mr-2 inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 text-sm font-semibold" href="/vendors/comparisons">Compare supplier offers for a purchase</Link> : null}{!context.dealerId && ["owner","admin","accounts"].includes(context.role) ? <Link className="mr-2 inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 text-sm font-semibold" href="/vendors/payment-releases">Payment releases</Link> : null}{!context.dealerId ? <ModuleWorkflows module="vendors" role={context.role} /> : null}</ModuleOverviewClient></>;
}
