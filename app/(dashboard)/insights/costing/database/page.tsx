import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CostTabs } from "@/components/modules/costing/shared";
import { CostJobsDatabase } from "@/components/modules/costing/costing";
import { getSessionContext } from "@/lib/auth";
import { COST_ROLES } from "@/lib/fs-costing/commands";

// FS-12: every completed job with its actual cost, searchable and sortable, 10 rows a page.
export default async function Page() {
  const context = await getSessionContext();
  if (context.dealerId || !(COST_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5">
    <PageHeader title="Job cost database" description="Every completed job with its actual cost, searchable and sortable, 10 rows a page." />
    <CostTabs current="/insights/costing/database" />
    <CostJobsDatabase />
  </div>;
}
