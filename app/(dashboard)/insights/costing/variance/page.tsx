import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CostTabs } from "@/components/modules/costing/shared";
import { VarianceReport } from "@/components/modules/costing/costing";
import { getSessionContext } from "@/lib/auth";
import { COST_ROLES, RECOVERY_DECIDERS } from "@/lib/fs-costing/commands";

// FS-12: quoted recovery, scrap and cost against what each job did, and the standard-recovery suggestions.
export default async function Page() {
  const context = await getSessionContext();
  if (context.dealerId || !(COST_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5">
    <PageHeader title="Estimate against actual" description="Quoted recovery, scrap and cost against what each job did, and the standard-recovery suggestions." />
    <CostTabs current="/insights/costing/variance" />
    <VarianceReport canDecide={(RECOVERY_DECIDERS as readonly string[]).includes(context.role)} />
  </div>;
}
