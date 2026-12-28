import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { RecordHistory } from "@/components/modules/shared/record-history";
import { Badge } from "@/components/ui/badge";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { entityLink } from "@/lib/entities/registry";
import { createClient } from "@/lib/supabase/server";

export default async function ShipmentRecord({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  const id = z.string().guid().safeParse((await params).id);
  if (!id.success || !hasRouteAccess(`/shipments/${id.data}`, context.role)) notFound();
  const { data, error } = await (await createClient()).from("shipments").select("shipment_number,status,dealer_order_id")
    .eq("company_id", context.companyId).eq("id", id.data).maybeSingle();
  if (error) throw new Error("Could not load shipment.");
  if (!data) notFound();
  const order = entityLink("dealer_order", data.dealer_order_id);
  return <div className="space-y-5"><PageHeader title={`Shipment ${data.shipment_number}`} status={<Badge value={data.status} />}
    actions={<div className="flex flex-wrap gap-3">
      {order && hasRouteAccess(order.href, context.role) ? <Link className="inline-flex min-h-11 items-center underline" href={order.href}>Open dealer order</Link> : null}
      {can(context.role, "approve", "dealer_inventory") ? <Link className="inline-flex min-h-11 items-center underline" href={`/shipments/${id.data}/receipt`}>Review receipt</Link> : null}
    </div>} />
    {!context.dealerId ? <RecordHistory type="shipments" id={id.data} /> : null}
  </div>;
}
