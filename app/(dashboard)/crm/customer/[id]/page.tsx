import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/utils/format";
import { labelize } from "@/types/app";
import { RecordHistory } from "@/components/modules/shared/record-history";

export default async function CustomerActivityPage({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  const id = z.string().guid().safeParse((await params).id);
  if (!id.success || !hasRouteAccess("/crm", context.role)) notFound();
  const supabase = await createClient();
  const [customer, activities] = await Promise.all([
    supabase.from("customers").select("customer_name,company_name").eq("company_id", context.companyId).eq("id", id.data).is("deleted_at", null).maybeSingle(),
    supabase.from("sales_activities").select("id,activity_type,activity_date,next_followup_date,notes").eq("company_id", context.companyId)
      .eq("customer_id", id.data).order("activity_date", { ascending: false }).order("id").limit(10),
  ]);
  if (customer.error || activities.error) throw new Error("Could not read customer activity.");
  if (!customer.data) notFound();
  return <div className="space-y-5">
    <PageHeader title={`Sales activity for ${customer.data.company_name || customer.data.customer_name}`} backHref={`/customers/${id.data}`} backLabel="Back to customer"
      actions={<Link href="/crm" className="inline-flex min-h-11 items-center underline">All CRM activity</Link>} />
    {activities.data?.length ? <ul className="divide-y rounded-2xl border bg-white" aria-label="Latest ten sales activities">{activities.data.map(row =>
      <li key={row.id} className="space-y-1 p-4"><p className="font-bold">{labelize(row.activity_type)}</p><p className="text-sm text-slate-700">{formatDate(row.activity_date)}{row.next_followup_date ? ` · Follow-up due ${formatDate(row.next_followup_date)}` : ""}</p>
        {row.notes ? <p className="whitespace-pre-wrap break-words text-sm">{row.notes}</p> : null}</li>)}</ul>
      : <EmptyState title="No sales activity recorded" description="Customer calls, inquiries, and follow-ups appear here when recorded in CRM." />}
    <RecordHistory type="customer" id={id.data} />
  </div>;
}
