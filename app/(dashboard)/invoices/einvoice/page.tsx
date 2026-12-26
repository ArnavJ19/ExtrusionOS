import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { EinvoiceClient } from "@/components/modules/autopilot-batch6/einvoice";
import { FINANCE_ROLES } from "@/lib/autopilot-batch6/commands";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { gstProviderConfiguration } from "@/lib/compliance/gst-provider";
import { runGstProviderAction } from "@/lib/actions/gst-provider";
import { Section } from "@/components/modules/order-to-cash/ui";

const inputClass = "mt-1 block field-full rounded-xl border border-slate-300 px-3 py-2 text-sm";
const secondaryClass = "min-h-10 rounded-xl border border-slate-300 px-3 text-sm font-bold";

export default async function EinvoicePage() {
  const context = await getSessionContext();
  if (context.dealerId || !(FINANCE_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const config = gstProviderConfiguration(context.companyId);
  const today = getBusinessDateBoundaries().today;
  return <div className="space-y-5"><PageHeader title="E-invoices" description="Export issued invoices as IRP JSON and record the IRN and signed QR they return." actions={<Link href="/invoices" className="text-sm font-bold underline">Back to invoices</Link>} />
    <EinvoiceClient today={today} provider={config ? { mode: config.mode, runAction: runGstProviderAction } : undefined} />
    <Section title="GSTR-1 working papers" description="Export issued invoices, credit notes and HSN totals for accounts review.">
      <form method="get" action="/api/reports/gst-outward" className="flex flex-wrap items-end gap-2">
        <label className="text-sm font-semibold">From<input type="date" name="from" defaultValue={`${today.slice(0,7)}-01`} className={inputClass} required /></label>
        <label className="text-sm font-semibold">To<input type="date" name="to" defaultValue={today} className={inputClass} required /></label>
        <button name="view" value="documents" className={secondaryClass}>Outward document register CSV</button>
        <button name="view" value="hsn" className={secondaryClass}>HSN summary CSV</button>
      </form>
    </Section>
  </div>;
}
