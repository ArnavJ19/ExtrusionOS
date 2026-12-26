import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { BorrowRequest } from "@/components/modules/fs-pending/metal-borrow";
import { getSessionContext } from "@/lib/auth";
import { METAL_BORROW_WRITERS } from "@/lib/fs-pending/commands";
import { createClient } from "@/lib/supabase/server";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";

export default async function BorrowMetalPage() {
  const context = await getSessionContext();
  if (context.dealerId || !(METAL_BORROW_WRITERS as readonly string[]).includes(context.role)) redirect("/inventory/customer-metal/borrows");
  const jobs = await (await createClient()).from("production_jobs").select("id,job_number,planned_date,orders(order_number)").eq("company_id", context.companyId)
    .in("status", ["planned", "ready", "in_progress", "on_hold"]).order("planned_date").order("id").limit(200);
  if (jobs.error) throw new Error("Could not load production jobs.");
  const options = jobs.data.map(job => {
    const order = Array.isArray(job.orders) ? job.orders[0] : job.orders;
    return { id: job.id as string, label: [job.job_number ?? "Job", order?.order_number].filter(Boolean).join(" · ") };
  });
  return <div className="mx-auto max-w-3xl space-y-5">
    <PageHeader title="Ask to borrow customer metal" description="The owner or an administrator approves before any metal moves." backHref="/inventory/customer-metal/borrows" backLabel="Borrowed metal" />
    <BorrowRequest jobs={options} earliest={getBusinessDateBoundaries().today} />
  </div>;
}
