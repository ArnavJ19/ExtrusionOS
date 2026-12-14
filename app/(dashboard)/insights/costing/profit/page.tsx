import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CostTabs } from "@/components/modules/costing/shared";
import { ProfitByDimension } from "@/components/modules/costing/costing";
import { getSessionContext } from "@/lib/auth";
import { COST_ROLES } from "@/lib/fs-costing/commands";

// FS-12: profit per order, customer, profile, die and press from fully costed, invoiced jobs.
export default async function Page() {
  const context = await getSessionContext();
  if (context.dealerId || !(COST_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5">
    <PageHeader title="Actual profit" description="Profit per order, customer, profile, die and press from fully costed, invoiced jobs." actions={<Link href="/insights/costing/profit/by" className="text-sm font-bold underline">Contribution, gross and net by dimension</Link>} />
    <CostTabs current="/insights/costing/profit" />
    <ProfitByDimension />
  </div>;
}
