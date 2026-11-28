import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { TallyClient } from "@/components/modules/dispatch-autopilot/tally";
import { importTallyTrialBalance } from "@/lib/actions/finance";

// AP-083: Tally voucher export.
export default async function Page({ searchParams }: { searchParams: Promise<{ period_end?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "accounts"].includes(context.role)) redirect("/invoices");
  const { period_end } = await searchParams;
  return <div className="mx-auto max-w-6xl space-y-5">
    <div><p className="text-xs font-black uppercase tracking-[0.16em] text-orange">Invoices</p><h1 className="text-2xl font-black">Tally export</h1>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">Each posted voucher goes to Tally once, in one import file a day.</p></div>
    <TallyClient periodEnd={typeof period_end === "string" && /^\d{4}-\d{2}-\d{2}$/.test(period_end) ? period_end : undefined} trialBalanceUpload={importTallyTrialBalance} />
  </div>;
}
