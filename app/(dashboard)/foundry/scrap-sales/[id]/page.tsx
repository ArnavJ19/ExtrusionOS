import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { ScrapSaleRecord } from "@/components/modules/autopilot-batch9/scrap-sales";
import { getSessionContext } from "@/lib/auth";
import { SCRAP_MANAGERS, SCRAP_MONEY, SCRAP_READERS } from "@/lib/autopilot-batch9/commands";
import { createClient } from "@/lib/supabase/server";

export default async function ScrapSalePage({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(SCRAP_READERS as readonly string[]).includes(context.role)) redirect("/foundry");
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) redirect("/foundry/scrap-sales");
  const canManage = (SCRAP_MANAGERS as readonly string[]).includes(context.role);
  const { data: lots, error } = canManage ? await (await createClient()).from("foundry_aluminium_scrap")
    .select("id,scrap_number,bin_label,available_weight_kg").eq("company_id", context.companyId)
    .in("status", ["available", "reserved"]).gt("available_weight_kg", 0).order("scrap_number").limit(50) : { data: [], error: null };
  return <div className="mx-auto max-w-4xl space-y-5">
    <PageHeader density="compact" title="Scrap sale" description="Weigh, invoice and record the receipt." actions={<Link href="/foundry/scrap-sales" className="text-sm font-bold underline">All scrap sales</Link>} />
    {error ? <p role="alert">Could not load available scrap lots.</p> : null}
    <ScrapSaleRecord id={id} canManage={canManage} canMoney={(SCRAP_MONEY as readonly string[]).includes(context.role)} lots={lots ?? []} />
  </div>;
}
