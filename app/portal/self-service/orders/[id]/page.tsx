import Link from "next/link";
import { notFound } from "next/navigation";
import { identity, type PortalTracking } from "@/lib/customer-service/models";
import { serviceRpc } from "@/lib/customer-service/server";
import { CustomerTracking, portalPath } from "@/components/modules/customer-service/portal";
import { ServiceHeading, serviceLink, Unavailable } from "@/components/modules/customer-service/layout";

export default async function TrackCustomerOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const order = identity.safeParse((await params).id);
  if (!order.success) notFound();
  const tracking = await serviceRpc<PortalTracking>("fs_customer_service", "track", { order_id: order.data });
  if (tracking.error?.code === "P0002" || tracking.error?.code === "42501") notFound();
  return <main className="mx-auto max-w-5xl space-y-5 p-4 sm:p-8">
    <ServiceHeading title={tracking.data?.order_number ?? "Order tracking"}>
      <Link className={serviceLink} href={portalPath}>Your orders</Link>
      <Link className={serviceLink} href={`${portalPath}/account`}>Account statement</Link>
    </ServiceHeading>
    {tracking.data ? <CustomerTracking tracking={tracking.data} /> : <Unavailable>Order tracking is temporarily unavailable.</Unavailable>}
  </main>;
}
