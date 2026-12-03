import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CostTabs } from "@/components/modules/costing/shared";
import { EnergyAllocation } from "@/components/modules/costing/costing";
import { getSessionContext } from "@/lib/auth";
import { COST_ROLES } from "@/lib/fs-costing/commands";

// FS-123: production kg on each energy reading from completed jobs, and its cost shared between the jobs pressed.
export default async function Page() {
  const context = await getSessionContext();
  if (context.dealerId || !(COST_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5">
    <PageHeader title="Energy into job cost" description="Production kg on each energy reading from completed jobs, and its cost shared between the jobs pressed." />
    <CostTabs current="/insights/costing/energy" />
    <EnergyAllocation />
  </div>;
}
