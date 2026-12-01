import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { PmPanel } from "@/components/modules/press/pm-panel";
import { getSessionContext } from "@/lib/auth";
import { PRESS_ASSET_ROLES } from "@/lib/press/asset-performance";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";

export default async function PressMaintenancePage() {
  const context = await getSessionContext();
  if (context.dealerId || !PRESS_ASSET_ROLES.some(role => role === context.role)) redirect("/production");
  return <div className="space-y-5">
    <PageHeader title="Press maintenance" backHref="/production/workstation" backLabel="Workstation"
      actions={<Link href="/production/floor#shift-oee" className="text-sm font-bold underline">Shift OEE</Link>} />
    <PmPanel today={getBusinessDateBoundaries().today} />
  </div>;
}
