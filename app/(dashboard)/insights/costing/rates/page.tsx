import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CostTabs } from "@/components/modules/costing/shared";
import { CostRates } from "@/components/modules/costing/costing";
import { getSessionContext } from "@/lib/auth";
import { COST_ROLES } from "@/lib/fs-costing/commands";

// FS-12: press-hour, electricity and scrap-credit rates the costing spine uses, with their history.
export default async function Page() {
  const context = await getSessionContext();
  if (context.dealerId || !(COST_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5">
    <PageHeader title="Costing rates" description="Press-hour, electricity and scrap-credit rates the costing spine uses, with their history." />
    <CostTabs current="/insights/costing/rates" />
    <CostRates />
  </div>;
}
