import { RecordDetailClient } from "@/components/modules/operations/record-detail-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ErpControlPanel } from "@/components/modules/erp-control-panel";
import { alloyDeviationControls, metalSourceDispositionControls } from "@/lib/workflow/erp-control-panels";
import { LotAssay, ScrapBinRegister } from "@/components/modules/foundry/foundry-registers";
import { ScrapLotLedger } from "@/components/modules/foundry/scrap-lot-ledger";
import { scrapWithdrawalRoles } from "@/lib/workflow/metal-materials";

export default async function AluminiumScrapDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ page?: string }>
}) {
  const { id } = await params;
  const context = await getSessionContext();
  if (context.dealerId || (!can(context.role, "read", "foundry") && context.role !== "inventory_manager")) redirect("/dashboard");
  const page = Math.min(100000, Math.max(1, Number.parseInt((await searchParams).page ?? "1", 10) || 1));
  const supabase = await createClient();
  const company = context.companyId;
  const [lot, ledger, counts, assay, packets] = await Promise.all([
    supabase.from("foundry_aluminium_scrap").select("id,alloy,status,available_weight_kg,scrap_source,bin_label,scrap_category").eq("company_id", company).eq("id", id).maybeSingle(),
    supabase.from("scrap_stock_movements").select("id,movement,source_id,quantity_kg,balance_kg,posted_at,reference").eq("company_id", company).eq("lot_id", id).order("posted_at", { ascending: false }).limit(10),
    supabase.from("scrap_yard_weighings").select("id,weighed_kg,recorded_at,reference,instrument_event_id").eq("company_id", company).eq("scrap_lot_id", id).order("recorded_at", { ascending: false }).limit(10),
    supabase.from("foundry_lot_assays").select("composition,certificate_reference").eq("company_id", company).eq("scrap_lot_id", id)
      .order("recorded_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("foundry_instrument_events").select("id,instrument_code,packet_id,readings").eq("company_id", company)
      .eq("kind", "platform_scale").eq("subject_kind", "scrap_bin").eq("subject_id", id).order("measured_at", { ascending: false }).limit(15)
  ]);
  const source = lot.data;
  const controls = source ? alloyDeviationControls(context, "foundry_aluminium_scrap", id, source.alloy ?? null) : [];
  const dispositions = source ? metalSourceDispositionControls(context, "foundry_aluminium_scrap", source) : [];
  return <div className="space-y-6">
    <RecordDetailClient moduleKey="foundry_scrap" context={context} recordId={id} canEdit={can(context.role, "update", "foundry")} />
    {[lot, ledger, counts, assay, packets].some(result => result.error) ? <p role="alert">Some scrap-bin evidence could not be loaded.</p> : null}
    {source ? <><ScrapBinRegister id={id} role={context.role} label={source.bin_label} category={source.scrap_category} balance={source.available_weight_kg}
      movements={ledger.data ?? []} counts={counts.data ?? []} packets={packets.data ?? []} />
      <LotAssay id={id} kind="scrap" role={context.role} assay={assay.data} /></> : null}
    <ScrapLotLedger id={id} page={page} mayWithdraw={scrapWithdrawalRoles.includes(context.role)
      && !!source && ["available", "reserved"].includes(source.status)} />
    <ErpControlPanel title="Lot disposition" actions={dispositions} />
    <ErpControlPanel title="Alloy segregation" actions={controls} />
  </div>;
}
