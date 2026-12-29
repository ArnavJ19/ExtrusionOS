import { ModuleWorkflows } from "@/components/modules/home-work/module-workflows";
import Link from "next/link";
import { ModuleOverviewClient } from "@/components/modules/operations/module-overview-client";
import { ModuleDisabled } from "@/components/ui/module-disabled";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { getFeatureFlagsForCompany, isFeatureEnabled } from "@/lib/enterprise/features";
import { createClient } from "@/lib/supabase/server";
import { canReadPlans } from "@/lib/workflow/inspection-plans";
import { redirect } from "next/navigation";
import { SpcAlarmsPanel } from "@/components/modules/autopilot-batch8/spc";
import { MTC_READERS, SPC_READERS } from "@/lib/autopilot-batch8/commands";
import { tracePath, traceReaders } from "@/lib/quality/workstream";

export default async function QualityPage() {
  const context = await getSessionContext();
  const supabase = await createClient();
  const flags = await getFeatureFlagsForCompany(supabase, context.companyId);
  if (!isFeatureEnabled(flags, "quality_compliance")) return <ModuleDisabled moduleName="quality_compliance" title="Quality" />;
  if (!can(context.role, "read", "quality")) redirect("/dashboard");
  return (
    <div className="space-y-2">
      <ModuleOverviewClient moduleKey="quality" context={context} canCreate={can(context.role, "create", "quality")} canUpdate={can(context.role, "update", "quality")}>
        {!context.dealerId ? <div className="flex flex-wrap gap-2">
      {!context.dealerId && ["owner", "admin", "quality"].includes(context.role) &&
        <Link href="/customers/service" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold text-neutral-900 hover:border-neutral-400 hover:bg-neutral-50">Customer NCRs</Link>}
      {["owner", "admin", "quality", "production_manager"].includes(context.role) ? <Link href="/quality/alloy-specifications" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold text-neutral-900 hover:border-neutral-400 hover:bg-neutral-50">Approved alloy specifications</Link> : null}
        </div> : null}
      </ModuleOverviewClient>
      {!context.dealerId && traceReaders.includes(context.role) && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4">
          <h2 className="section-title">Material trace and release</h2>
          <div className="mt-3 flex flex-wrap gap-2 text-sm">
            <Link href={tracePath} className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold text-neutral-900 hover:border-neutral-400 hover:bg-neutral-50">Trace a lot or bundle</Link>
            {context.role !== "accounts" && <Link href={`${tracePath}?view=recalls`} className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold text-neutral-900 hover:border-neutral-400 hover:bg-neutral-50">View recall register</Link>}
            <Link href={`${tracePath}?view=custody`} className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold text-neutral-900 hover:border-neutral-400 hover:bg-neutral-50">View vendor custody</Link>
            {context.role !== "accounts" && <Link href="/quality/release" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold text-neutral-900 hover:border-neutral-400 hover:bg-neutral-50">Material release and restrictions</Link>}
            {["owner", "admin", "quality", "factory_manager", "production_manager"].includes(context.role) && <Link href="/quality/analytics" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold text-neutral-900 hover:border-neutral-400 hover:bg-neutral-50">First-pass yield and Pareto</Link>}
            {["owner", "admin", "quality", "factory_manager", "production_manager"].includes(context.role) && <Link href="/quality/engineering-documents" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold text-neutral-900 hover:border-neutral-400 hover:bg-neutral-50">Engineering documents</Link>}
          </div>
        </section>
      )}
      {!context.dealerId && canReadPlans(context.role) ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div><p className="text-xs font-black uppercase tracking-[0.16em] text-orange">Inspection Standards</p><h2 className="section-title mt-1">Inspection Plans</h2><p className="mt-1 text-sm font-medium text-slate-500">Approved tests, limits and sampling per profile. Inspections with a plan are approved only when every result is recorded and within limits.</p></div>
            <Link href="/quality/plans" className="inline-flex items-center justify-center rounded-xl bg-charcoal px-4 py-2.5 text-sm font-bold text-white transition hover:bg-charcoal/90">Open Plans</Link>
          </div>
        </div>
      ) : null}
      {!context.dealerId && ["owner", "admin", "quality", "factory_manager", "production_manager"].includes(context.role) ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div><p className="text-xs font-black uppercase tracking-[0.16em] text-orange">From press output</p><h2 className="section-title mt-1">In-process samples</h2><p className="mt-1 text-sm font-medium text-slate-500">First-piece, periodic and last-piece samples created automatically from pushes; missed samples can block QC release.</p></div>
            <Link href="/quality/samples" className="inline-flex items-center justify-center rounded-xl bg-charcoal px-4 py-2.5 text-sm font-bold text-white transition hover:bg-charcoal/90">Open samples</Link>
          </div>
        </div>
      ) : null}
      {/* Order lifecycle orchestration: held lots and corrections of earlier approvals. */}
      {!context.dealerId && ["owner", "admin", "quality", "factory_manager", "production_manager"].includes(context.role) ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div><p className="text-xs font-black uppercase tracking-[0.16em] text-orange">Nonconforming material</p><h2 className="section-title mt-1">Containment and QC reversals</h2><p className="mt-1 text-sm font-medium text-slate-500">Lots held after a failed sample, and earlier approvals QA has reversed to rejected or rework.</p></div>
            <div className="flex flex-wrap gap-2">
              <Link href="/quality/containment" className="inline-flex items-center justify-center rounded-xl bg-charcoal px-4 py-2.5 text-sm font-bold text-white transition hover:bg-charcoal/90">Open containment</Link>
              <Link href="/quality/reversals" className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-charcoal transition hover:bg-slate-50">QC reversals</Link>
              <Link href="/quality/final-qc" className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-charcoal transition hover:bg-slate-50">Ageing and final QC</Link>
            </div>
          </div>
        </div>
      ) : null}
      {/* Order lifecycle Phase 7: customer complaints with containment, root cause, resolution and closure. */}
      {!context.dealerId && ["owner", "admin", "quality", "factory_manager", "production_manager", "production", "sales_manager", "sales", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "viewer"].includes(context.role) ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div><p className="text-xs font-black uppercase tracking-[0.16em] text-orange">Customer complaints</p><h2 className="section-title mt-1">Complaints and corrective action</h2><p className="mt-1 text-sm font-medium text-slate-500">Each complaint from containment and root cause to the agreed resolution, replacement or credit note, and closure by a second person.</p></div>
            <div className="flex flex-wrap gap-2">
              <Link href="/quality/complaints" className="inline-flex items-center justify-center rounded-xl bg-charcoal px-4 py-2.5 text-sm font-bold text-white transition hover:bg-charcoal/90">Open complaints</Link>
              <Link href="/quality/complaints/database" className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-charcoal transition hover:bg-slate-50">Complaint database</Link>
            </div>
          </div>
        </div>
      ) : null}
      {/* AP-052: drift alarms are QC's queue on the quality overview. */}
      {!context.dealerId && (SPC_READERS as readonly string[]).includes(context.role) ? <SpcAlarmsPanel /> : null}
      {!context.dealerId && (MTC_READERS as readonly string[]).includes(context.role) ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div><p className="text-xs font-black uppercase tracking-[0.16em] text-orange">Incoming billet</p><h2 className="section-title mt-1">Mill test certificates</h2><p className="mt-1 text-sm font-medium text-slate-500">Chemistry read from supplier certificates and checked against the alloy specification; batches still without one.</p></div>
            <Link href="/quality/certificates" className="inline-flex items-center justify-center rounded-xl bg-charcoal px-4 py-2.5 text-sm font-bold text-white transition hover:bg-charcoal/90">Open certificates</Link>
          </div>
        </div>
      ) : null}
      {!context.dealerId ? <ModuleWorkflows module="quality" role={context.role} /> : null}
    </div>
  );
}
