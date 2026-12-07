import { QuotesClient } from "@/components/modules/quotes-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

export default async function NewQuotePage({ searchParams }: { searchParams: Promise<{ repeat_from?: string; repeat_order?: string; enquiry?: string; opportunity?: string }> }) {
  const context = await getSessionContext();
  if (!can(context.role, "create", "quotes")) redirect("/quotes");
  const query = await searchParams;
  const id = z.string().guid().safeParse(query.opportunity);
  let opportunity;
  if (id.success && !context.dealerId && ["owner", "admin"].includes(context.role)) {
    const supabase = await createClient();
    const result = await supabase.rpc("sales_demand_command", { p_command: "opportunities", p_payload: { id: id.data } });
    const row = result.data?.[0];
    if (result.error || !row?.customer_id) redirect("/crm");
    const customer = await supabase.from("customers").select("id, customer_name, company_name, gst_number, billing_address, shipping_address")
      .eq("company_id", context.companyId).eq("id", row.customer_id).eq("is_active", true).is("deleted_at", null).maybeSingle();
    if (customer.error || !customer.data) redirect("/crm");
    opportunity = { id: id.data, name: String(row.opportunity_name), customer: customer.data };
  }
  return <QuotesClient context={context} mode="form" repeatFromId={typeof query.repeat_from === "string" ? query.repeat_from : undefined}
    repeatOrderId={z.string().guid().safeParse(query.repeat_order).data} enquiryId={z.string().guid().safeParse(query.enquiry).data} opportunity={opportunity} />;
}
