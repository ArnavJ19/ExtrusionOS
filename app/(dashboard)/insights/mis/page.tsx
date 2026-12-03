import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CostTabs } from "@/components/modules/costing/shared";
import { MisPacks } from "@/components/modules/costing/mis";
import { getSessionContext } from "@/lib/auth";
import { MIS_ROLES } from "@/lib/fs-costing/commands";

// FS-74: the monthly management pack against budget and last year, issued on the first working day.
export default async function Page() {
  const context = await getSessionContext();
  if (context.dealerId || !(MIS_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5">
    <PageHeader title="MIS packs" description="The monthly management pack against budget and last year, issued on the first working day." />
    <CostTabs current="/insights/mis" />
    <MisPacks canGenerate />
  </div>;
}
