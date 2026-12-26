import { DieConflictsPanel } from "@/components/modules/autopilot-batch8/die-availability";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { PressScheduleGrid } from "@/components/modules/production-planning/press-schedule-grid";
import { ModuleDisabled } from "@/components/ui/module-disabled";
import { EmptyState } from "@/components/ui/empty-state";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { getFeatureFlagsForCompany, isFeatureEnabled } from "@/lib/enterprise/features";
import { createClient } from "@/lib/supabase/server";
import { recommendPress } from "@/lib/calculations/press-selection";
import { PRESS_PROFILE_COLUMNS, loadPressSpecs, toPressProfile } from "@/lib/production/press-recommendation";
import { PRESS_PLANNING_MANAGERS } from "@/lib/intelligence/press-planning";

export default async function ProductionSchedulePage() {
  const context = await getSessionContext();
  const supabase = await createClient();
  const flags = await getFeatureFlagsForCompany(supabase, context.companyId);
  if (!isFeatureEnabled(flags, "production_planning")) return <ModuleDisabled moduleName="production_planning" title="Production Schedule" />;
  if (!can(context.role, "read", "production")) redirect("/dashboard");

  const now = new Date();
  const windowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toISOString();
  const windowEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 14).toISOString();

  const [pressesResult, jobsResult, slotsResult, activeSlotsResult, pressSpecs] = await Promise.all([
    supabase
      .from("machines")
      .select("id, machine_name, machine_type, status, press_capacity_ton")
      .eq("company_id", context.companyId)
      .eq("machine_type", "extrusion_press")
      .eq("is_active", true)
      .in("status", ["active", "operational", "idle"])
      .order("machine_name", { ascending: true }),
    supabase
      .from("production_jobs")
      .select(`id, job_number, status, planned_date, planned_quantity_kg, shift, machine_id, length_per_piece_m, order:orders(order_number, priority, customers(company_name, customer_name)), profile:aluminium_profiles(profile_code, profile_name, ${PRESS_PROFILE_COLUMNS}), die:dies(die_number, number_of_cavities)`)
      .eq("company_id", context.companyId)
      .in("status", ["planned", "ready", "in_progress", "on_hold"])
      .order("planned_date", { ascending: true, nullsFirst: true })
      .limit(200),
    supabase
      .from("production_plan_slots")
      .select("id, production_job_id, machine_id, planned_start_at, planned_end_at, shift, sequence_number, capacity_kg, status")
      .eq("company_id", context.companyId)
      // The planning window, plus any older scheduled slot saved without an end time so it can be repaired here.
      .or(`and(planned_start_at.gte.${windowStart},planned_start_at.lte.${windowEnd}),and(status.eq.scheduled,planned_end_at.is.null)`)
      .neq("status", "cancelled")
      .order("planned_start_at", { ascending: true }),
    // Jobs that already hold an active press slot, in or out of the window, cannot be given a second one.
    supabase
      .from("production_plan_slots")
      .select("production_job_id")
      .eq("company_id", context.companyId)
      .in("status", ["scheduled", "released"]),
    context.dealerId ? null : loadPressSpecs(supabase, context.companyId)
  ]);

  if (pressesResult.error) throw pressesResult.error;
  if (jobsResult.error) throw jobsResult.error;
  if (slotsResult.error) throw slotsResult.error;
  if (activeSlotsResult.error) throw activeSlotsResult.error;

  const presses = (pressesResult.data ?? []) as any[];
  const jobs = (jobsResult.data ?? []) as any[];
  const slots = (slotsResult.data ?? []) as any[];
  const activeSlotJobIds = [...new Set((activeSlotsResult.data ?? []).map(row => String(row.production_job_id)))];
  // Only presses that can take work now are compared.
  const available = (pressSpecs ?? []).filter(spec => presses.some(press => press.id === spec.machine_id));
  const recommendations = Object.fromEntries(!available.length ? [] : jobs.filter(job => job.profile)
    .map(job => [job.id, recommendPress(toPressProfile(job.profile, job.die, job.length_per_piece_m), available, Number(job.planned_quantity_kg) || null)]));
  const canPlan = !context.dealerId && (PRESS_PLANNING_MANAGERS as readonly string[]).includes(context.role);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Production Schedule"
        description="Assign order-backed extrusion jobs to available presses, shifts, and release slots."
        actions={canPlan ? <div className="flex flex-wrap gap-3 text-sm font-bold">
          <Link className="underline" href="/production/schedule/draft">Auto-arrange draft</Link>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- A document navigation loads the camera permission header for the planning tabs. */}
          <a className="underline" href="/production/press-planning">Recipes and tooling</a>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- A document navigation loads the camera permission header. */}
          <a className="underline" href="/production/press-planning?tab=oven">Die oven</a>
          <Link className="underline" href="/production/material-plan">Material plan</Link>
          <Link className="underline" href="/production/promise#reflow">Orders at risk</Link>
        </div> : undefined}
      />
      {!presses.length ? (
        <EmptyState title="No extrusion presses available" description="Add active extrusion presses in Machines before scheduling production jobs." />
      ) : !jobs.length ? (
        <EmptyState title="No production jobs ready to schedule" description="Create production jobs from open orders, then return here to assign press slots." />
      ) : (
        <PressScheduleGrid presses={presses} jobs={jobs} slots={slots} activeSlotJobIds={activeSlotJobIds} canUpdate={can(context.role, "update", "production")} canSuggest={canPlan} recommendations={recommendations} />
      )}
      {!context.dealerId ? <DieConflictsPanel /> : null}
    </div>
  );
}
