import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CostTabs } from "@/components/modules/costing/shared";
import { CostingOverview } from "@/components/modules/costing/costing";
import { getSessionContext } from "@/lib/auth";
import { COST_ROLES } from "@/lib/fs-costing/commands";

// FS-12: actual cost per job, per kg and per order from recorded production, purchases, readings and bills.
export default async function Page() {
  const context = await getSessionContext();
  if (context.dealerId || !(COST_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5">
    <PageHeader title="Costing" description="Actual cost per job, per kg and per order from recorded production, purchases, readings and bills." />
    <CostTabs current="/insights/costing" />
    <CostingOverview />
  </div>;
}
