import { RecordDetailClient } from "@/components/modules/operations/record-detail-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ErpControlPanel } from "@/components/modules/erp-control-panel";
import { alloyDeviationControls, metalSourceDispositionControls } from "@/lib/workflow/erp-control-panels";
import { LotAssay } from "@/components/modules/foundry/foundry-registers";

export default async function ExternalSourceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const context = await getSessionContext();
  if (!can(context.role, "read", "foundry")) redirect("/dashboard");
  const supabase = await createClient();
  const { data: source } = await supabase.from("foundry_external_aluminium_sources").select("id, alloy, status, available_weight_kg").eq("company_id", context.companyId).eq("id", id).maybeSingle();
  const controls = source ? alloyDeviationControls(context, "foundry_external_aluminium_sources", id, source.alloy ?? null) : [];
  const dispositions = source ? metalSourceDispositionControls(context, "foundry_external_aluminium_sources", source) : [];
  const assay = source ? await supabase.from("foundry_lot_assays").select("composition,certificate_reference")
    .eq("company_id", context.companyId).eq("external_lot_id", id).order("recorded_at", { ascending: false }).limit(1).maybeSingle() : null;
  return <div className="space-y-6">
    <RecordDetailClient moduleKey="foundry_external_sources" context={context} recordId={id} canEdit={can(context.role, "update", "foundry")} />
    {assay?.error ? <p role="alert">The lot analysis could not be loaded.</p> : source ? <LotAssay id={id} kind="external" role={context.role} assay={assay?.data ?? null} /> : null}
    <ErpControlPanel title="Lot disposition" actions={dispositions} />
    <ErpControlPanel title="Alloy segregation" actions={controls} />
  </div>;
}
