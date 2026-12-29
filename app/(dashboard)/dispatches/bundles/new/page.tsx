import { z } from "zod";
import Link from "next/link";
import { getSessionContext } from "@/lib/auth";
import { redirect } from "next/navigation";
import { PhysicalBundleCapture } from "@/components/modules/dispatches/physical-bundles";
import { PackingPlanPanel } from "@/components/modules/dispatch-autopilot/packing";
import { PageHeader } from "@/components/layout/page-header";
import { getFloorLanguage } from "@/lib/i18n/floor-server";
export default async function NewPhysicalBundlePage({searchParams}:{searchParams:Promise<{order_id?:string}>}){
  const context=await getSessionContext();
  if(context.dealerId||!["owner","admin","factory_manager","dispatch_manager","dispatch","inventory_manager"].includes(context.role))redirect("/dispatches");
  const query=await searchParams,id=z.string().guid().safeParse(query.order_id);
  return id.success?<div className="space-y-4"><PackingPlanPanel orderId={id.data} compact /><PhysicalBundleCapture lang={await getFloorLanguage()} key={`${context.companyId}:${context.userId}:${id.data}`} orderId={id.data} companyId={context.companyId} userId={context.userId}/></div>:<div className="space-y-5"><PageHeader title="Record bundles" description="Bundles are recorded against one order." /><div className="rounded-2xl border border-neutral-200 bg-white p-6 text-center"><p className="text-sm text-neutral-600">Choose the order in dispatch preparation, then record its bundles here.</p><Link className="action-primary mt-4" href="/dispatches/new">Choose an order</Link></div></div>;
}
