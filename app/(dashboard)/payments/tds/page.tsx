import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { TdsClient } from "@/components/modules/autopilot-batch6/tds";
import { FINANCE_ROLES } from "@/lib/autopilot-batch6/commands";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";

export default async function TdsPage() {
  const context = await getSessionContext();
  if (context.dealerId || !(FINANCE_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5"><PageHeader title="Customer TDS" description="TDS customers deducted, by invoice and quarter, reconciled with the tax credit statement." actions={<Link href="/payments" className="text-sm font-bold underline">Back to payments</Link>} />
    <TdsClient today={getBusinessDateBoundaries().today} /></div>;
}
