import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { MetalExposureClient } from "@/components/modules/intelligence/metal-exposure";
import { getSessionContext } from "@/lib/auth";
import { EXPOSURE_ROLES } from "@/lib/intelligence/commands";

// FS-72: metal price exposure and back-to-back bookings. Visibility only.
export default async function MetalExposurePage() {
  const context = await getSessionContext();
  if (context.dealerId || !(EXPOSURE_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5">
    <PageHeader title="Metal price exposure" description="Review fixed-price orders, priced metal supply, and purchases booked against sales." actions={<><Link href="/insights/metal-exposure/register" className="text-sm font-bold underline">Register by order</Link> <Link href="/insights" className="text-sm font-bold underline">Insights</Link></>} />
    <MetalExposureClient canSetLimit={context.role === "owner"} />
  </div>;
}
