import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CostTabs } from "@/components/modules/costing/shared";
import { MisPackView } from "@/components/modules/costing/mis";
import { getSessionContext } from "@/lib/auth";
import { MIS_ROLES } from "@/lib/fs-costing/commands";

// FS-74: one issued MIS pack, as stored. The PDF prints the same rows.
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(MIS_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const { id } = await params;
  return <div className="space-y-5">
    <PageHeader title="MIS pack" description="One issued MIS pack, as stored. The PDF prints the same rows." />
    <CostTabs current="/insights/mis" />
    <MisPackView id={id} />
  </div>;
}
