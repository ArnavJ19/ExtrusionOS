import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CostTabs } from "@/components/modules/costing/shared";
import { BudgetEditor } from "@/components/modules/costing/mis";
import { getSessionContext } from "@/lib/auth";
import { MIS_ROLES } from "@/lib/fs-costing/commands";

// FS-74: monthly targets for tonnes, recovery, conversion cost, net invoicing and collections.
export default async function Page() {
  const context = await getSessionContext();
  if (context.dealerId || !(MIS_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5">
    <PageHeader title="Budget" description="Monthly targets for tonnes, recovery, conversion cost, net invoicing and collections." />
    <CostTabs current="/insights/mis/budget" />
    <BudgetEditor />
  </div>;
}
