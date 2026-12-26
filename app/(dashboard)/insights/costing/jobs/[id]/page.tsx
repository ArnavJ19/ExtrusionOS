import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CostTabs } from "@/components/modules/costing/shared";
import { CostJobDetail } from "@/components/modules/costing/costing";
import { getSessionContext } from "@/lib/auth";
import { COST_ROLES } from "@/lib/fs-costing/commands";
import { RecordHistory } from "@/components/modules/shared/record-history";

// FS-12: one job's actual cost line by line against its quotation, with the basis of each line.
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(COST_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const { id } = await params;
  return <div className="space-y-5">
    <PageHeader title="Job cost" description="One job's actual cost line by line against its quotation, with the basis of each line." />
    <CostTabs current="/insights/costing/database" />
    <CostJobDetail id={id} />
    <RecordHistory type="production_job" id={id} />
  </div>;
}
