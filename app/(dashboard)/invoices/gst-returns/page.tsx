import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { GstReturn } from "@/components/modules/fs-pending/gst";
import { getSessionContext } from "@/lib/auth";
import { GST_RETURN_ROLES } from "@/lib/fs-pending/commands";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";

export default async function GstReturnsPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(GST_RETURN_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const { today } = getBusinessDateBoundaries();
  const asked = (await searchParams).month ?? "";
  // Returns are filed after the month ends, so the previous month opens first.
  const [year, number] = today.split("-").map(Number);
  const previous = number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, "0")}`;
  const month = /^20\d{2}-(0[1-9]|1[0-2])$/.test(asked) && asked <= today.slice(0, 7) ? asked : previous;
  return <div className="space-y-5">
    <PageHeader title="Monthly GST return" description="Compare the filed GSTR-1 with the invoices and credit notes issued here." backHref="/invoices" backLabel="Invoices" />
    <GstReturn key={month} month={`${month}-01`} today={today} />
  </div>;
}
