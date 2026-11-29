import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

async function linkAccount(form: FormData) {
  "use server";
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin"].includes(context.role)) redirect("/systems-configurator");
  const parsed = z.object({ dealer_code: z.string().trim().min(1).max(80), customer_id: z.string().uuid() }).safeParse(Object.fromEntries(form));
  if (!parsed.success) redirect("/systems-configurator/dealers?result=Choose%20a%20dealer%20and%20customer");
  const result = await (await createClient()).rpc("dealer_configurator_command", { p_command: "account.link", p_payload: parsed.data });
  redirect(`/systems-configurator/dealers?result=${encodeURIComponent(result.error?.message ?? "Dealer billing account linked.")}`);
}

export default async function DealerConfiguratorSetup({ searchParams }: { searchParams: Promise<{ search?: string; result?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin"].includes(context.role)) redirect("/systems-configurator");
  const params = await searchParams;
  const search = typeof params.search === "string" ? params.search.trim().slice(0, 80).replace(/[%_]/g, "") : "";
  const customers = await (await createClient()).from("customers").select("id, customer_name, company_name")
    .eq("company_id", context.companyId).eq("customer_type", "dealer").eq("is_active", true).is("deleted_at", null)
    .ilike("customer_name", `%${search}%`).order("customer_name").limit(20);
  return <main className="space-y-5">
    <PageHeader title="Dealer configurator access" description="Link a dealer code with its billing customer. The owner also enables system orders in the configurator."
      actions={<Link href="/systems-configurator" className="text-sm font-bold underline">Configurator</Link>} />
    {typeof params.result === "string" ? <p role="status">{params.result.slice(0, 180)}</p> : null}
    {customers.error ? <p role="alert">Billing customers are unavailable.</p> : null}
    <form className="flex flex-wrap items-end gap-3">
      <label className="grid max-w-md gap-1 text-sm font-semibold">Find dealer-class customer<input className="form-input" name="search" defaultValue={search} /></label>
      <button className="rounded-xl border bg-white px-4 py-3 text-sm font-bold">Search</button>
    </form>
    <form action={linkAccount} className="grid max-w-lg gap-3 rounded-xl border bg-white p-4">
      <label className="grid gap-1 text-sm font-semibold">Dealer code<input className="form-input" name="dealer_code" required maxLength={80} /></label>
      <label className="grid gap-1 text-sm font-semibold">Billing customer<select className="form-input" name="customer_id" required defaultValue="">
        <option value="">Choose a customer</option>{(customers.data ?? []).map((customer) => <option key={customer.id} value={customer.id}>{customer.company_name || customer.customer_name}</option>)}
      </select></label>
      <button className="rounded-xl bg-charcoal px-4 py-3 text-sm font-bold text-white">Link dealer account</button>
    </form>
  </main>;
}
