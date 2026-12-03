import Link from "next/link";
import { redirect } from "next/navigation";
import { JobsPanel } from "@/components/modules/autopilot/jobs-panel";
import { AlertResolutionsPanel } from "@/components/modules/order-to-cash/quotes-alerts";
import { ModuleDisabled } from "@/components/ui/module-disabled";
import { autopilotAction } from "@/lib/actions/autopilot";
import { getSessionContext } from "@/lib/auth";
import { getFeatureFlagsForCompany, isFeatureEnabled } from "@/lib/enterprise/features";
import { jobsOverviewSchema } from "@/lib/jobs/registry";
import { createClient } from "@/lib/supabase/server";

export default async function AutomationPage() {
  const context = await getSessionContext();
  if (!["owner", "admin"].includes(context.role)) redirect("/dashboard");

  const supabase = await createClient();
  const [flags, jobsResult] = await Promise.all([getFeatureFlagsForCompany(supabase, context.companyId), autopilotAction("ap_jobs", "overview", {})]);
  const jobs = jobsResult.success ? jobsOverviewSchema.safeParse(jobsResult.data) : null;
  // AP-001: scheduled jobs are system health, so they show even when the rule builder module is switched off.
  const jobsPanel = <><Link href="/automation/health" className="inline-flex min-h-10 items-center rounded-xl bg-neutral-950 px-3 text-sm font-semibold text-white">System health</Link> <Link href="/settings/automation-quality" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 text-sm font-semibold">Automation quality</Link><JobsPanel initial={jobs?.success ? jobs.data : null} initialError={jobs?.success ? null : jobsResult.success ? "The job ledger returned an unexpected result." : jobsResult.error} /><AlertResolutionsPanel /></>;
  if (!isFeatureEnabled(flags, "automation")) return <div className="space-y-5">{jobsPanel}<ModuleDisabled moduleName="automation" title="Automation rule builder" /></div>;

  return <div className="space-y-5">{jobsPanel}<section className="rounded-2xl border border-amber-200 bg-amber-50 p-5" aria-labelledby="legacy-automation-title">
    <h2 id="legacy-automation-title" className="font-bold text-amber-950">Legacy rule builder is unavailable</h2>
    <p className="mt-2 text-sm text-amber-900">Rules saved in the former builder have no server executor. They do not perform actions. Existing rules and simulation history are retained for review. Use the scheduled jobs above for operational automation.</p>
  </section></div>;
}
