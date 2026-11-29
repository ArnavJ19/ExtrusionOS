import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CounterSale } from "@/components/modules/quotes/counter-sale";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export default async function CounterSalesPage() {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin"].includes(context.role)) redirect("/quotes");
  const { data, error } = await (await createClient()).rpc("counter_sale_command", { p_command: "settings", p_payload: {} });
  return <div className="space-y-5">
    <PageHeader title="Counter sales" description="Price a released bundle for customer pickup and issue its invoice and gate pass."
      actions={<Link className="text-sm font-bold underline" href="/quotes/rates">Costing rates</Link>} />
    {error ? <p role="alert" className="rounded-xl border p-4 text-sm">{error.message}</p> : <CounterSale settings={data} owner={context.role === "owner"} />}
  </div>;
}
