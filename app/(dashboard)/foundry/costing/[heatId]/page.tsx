import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { HeatCostForm, HeatCostSheetView } from "@/components/modules/foundry/foundry-intel";
import { getSessionContext } from "@/lib/auth";
import { foundryIntelAction } from "@/lib/actions/foundry-intel";
import { costPreviewSchema, setupListSchema } from "@/lib/workflow/foundry-intel";

const COST_ROLES = ["owner", "admin", "accounts"];

export default async function HeatCostPage({ params }: { params: Promise<{ heatId: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !COST_ROLES.includes(context.role)) redirect("/foundry");
  const { heatId } = await params;
  if (!z.string().guid().safeParse(heatId).success) redirect("/foundry/costing");
  const [pr, sr] = await Promise.all([foundryIntelAction({ command: "cost.preview", heat_id: heatId }), foundryIntelAction({ command: "setup.list" })]);
  const preview = pr.success ? costPreviewSchema.safeParse(pr.data).data : undefined;
  const setup = sr.success ? setupListSchema.safeParse(sr.data).data : undefined;
  return (
    <div className="space-y-5">
      <PageHeader title={`Heat cost${preview?.sheet.heat_number ? ` · ${preview.sheet.heat_number}` : ""}`}
        description={preview?.final ? "This heat's cost is fixed. Corrections are made on later heats, not by changing this one." : "Enter the conversion costs and credits, preview, then fix the cost."}
        backHref="/foundry/costing" backLabel="Heat costing" />
      {!preview ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{pr.success ? "The heat cost could not be read." : pr.error}</p>
        : <section className="rounded-3xl border border-slate-200 bg-white p-5">{preview.final ? <HeatCostSheetView sheet={preview.sheet} />
          : <HeatCostForm heatId={heatId} initial={preview.sheet} materials={setup?.materials ?? []} />}</section>}
    </div>
  );
}
