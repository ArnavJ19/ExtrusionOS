import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { GstAutomation, GstQueue } from "@/components/modules/fs-pending/gst";
import { getSessionContext } from "@/lib/auth";
import { gstProviderConfiguration } from "@/lib/compliance/gst-provider";
import { GST_QUEUE_READERS, GST_RETURN_ROLES } from "@/lib/fs-pending/commands";

export default async function GstQueuePage() {
  const context = await getSessionContext();
  if (context.dealerId || !(GST_QUEUE_READERS as readonly string[]).includes(context.role)) redirect("/dashboard");
  const accounts = (GST_RETURN_ROLES as readonly string[]).includes(context.role);
  return <div className="space-y-5">
    <PageHeader title="GST submissions" description="E-invoices and e-way bills sent to the GST provider." backHref={accounts ? "/invoices" : "/dispatches"} backLabel={accounts ? "Invoices" : "Dispatches"}
      actions={accounts ? <Link className="rounded-xl border bg-white px-4 py-2 text-sm font-bold" href="/invoices/gst-returns">Monthly returns</Link> : undefined} />
    <GstAutomation providerMode={gstProviderConfiguration(context.companyId)?.mode ?? null} />
    <GstQueue />
  </div>;
}
