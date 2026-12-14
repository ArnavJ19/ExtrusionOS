import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { ChargeAdvisorForm, ChargeSetup } from "@/components/modules/foundry/foundry-intel";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { foundryIntelAction } from "@/lib/actions/foundry-intel";
import { createClient } from "@/lib/supabase/server";
import { setupListSchema } from "@/lib/workflow/foundry-intel";

export default async function ChargeAdvisorPage() {
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "foundry")) redirect("/dashboard");
  const [sr, specs] = await Promise.all([foundryIntelAction({ command: "setup.list" }),
    (await createClient()).from("alloy_specifications").select("alloy").eq("company_id", context.companyId).eq("status", "approved").limit(200)]);
  const setup = sr.success ? setupListSchema.safeParse(sr.data).data : undefined;
  const alloys = [...new Set((specs.data ?? []).map((s) => s.alloy))].sort();
  return (
    <div className="space-y-5">
      <PageHeader title="Charge advisor" description="Recommends a furnace charge from assayed lots, primary aluminium and master alloys that keeps the predicted melt inside the approved limits. Spectro tests and quality release still decide."
        backHref="/foundry" backLabel="Foundry" />
      {!setup ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{sr.success ? "The charge advisor could not be read." : sr.error}</p> : <>
        <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Recommend a charge</h2>
          {alloys.length ? null : <p className="text-sm text-amber-900">No alloy has an approved specification yet, so no charge can be shown to comply.</p>}
          <ChargeAdvisorForm alloys={alloys} /></section>
        <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Charge materials</h2><ChargeSetup setup={setup} /></section>
      </>}
    </div>
  );
}
