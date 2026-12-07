import { RecordFormClient } from "@/components/modules/operations/record-form-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { canRunErpControl } from "@/lib/workflow/erp-control-roles";
import { createClient } from "@/lib/supabase/server";

export default async function NewQualityInspectionPage({ searchParams }: { searchParams: Promise<{ stockBatch?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId) redirect("/dashboard");
  const { stockBatch } = await searchParams;
  if (stockBatch) {
    if (!canRunErpControl(context.role, "stock_qc_release")) redirect("/quality");
    if (!z.string().guid().safeParse(stockBatch).success) notFound();
    const db = await createClient();
    const { data, error } = await db.from("profile_stock_batches").select("id, profile_id, bundle_number, total_weight_kg")
      .eq("company_id", context.companyId).eq("id", stockBatch).is("dealer_id", null).in("status", ["available", "reserved", "rejected"])
      .neq("qc_status", "not_required").gt("total_weight_kg", 0).maybeSingle();
    if (error) throw new Error("The selected stock batch could not be loaded. Refresh and try again.");
    if (!data) notFound();
    return <RecordFormClient moduleKey="quality" context={context} inspectionStockBatch={data} />;
  }
  if (!can(context.role, "create", "quality")) redirect("/dashboard");
  return <RecordFormClient moduleKey="quality" context={context} />;
}
