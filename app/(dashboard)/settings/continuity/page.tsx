import Link from "next/link";
import { redirect, notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { continuityAction } from "@/lib/actions/continuity";
import { CONTINUITY_CAPABILITIES, CONTINUITY_ROLES, continuityStatusSchema, orderContinuitySignals } from "@/lib/continuity/continuity";
import { SHOW_INTERNAL_SCREENS } from "@/lib/internal-screens";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const STATE_STYLE = { fail: "border-rose-300 bg-rose-50", warn: "border-amber-300 bg-amber-50", unknown: "border-slate-200 bg-slate-50", ok: "border-slate-200 bg-white" } as const;
const STATE_LABEL = { fail: "Act now", warn: "Check", unknown: "Not checked", ok: "OK" } as const;
const BADGE = { fail: "bg-rose-600 text-white", warn: "bg-amber-500 text-white", unknown: "bg-slate-300 text-slate-800", ok: "bg-emerald-100 text-emerald-900" } as const;
const CAPABILITY = {
  implemented: ["Runs in the system", "bg-emerald-100 text-emerald-900"],
  procedure: ["Procedure a person runs and records", "bg-sky-100 text-sky-900"],
  external: ["Depends on the hosting plan", "bg-amber-100 text-amber-900"],
} as const;

// Phase 17 (§52): can the factory keep working, and recover, when the network, the application or the database fails?
// What is not backed up or not drilled comes first; the recovery objectives are not claimed as met until a reviewed
// drill measures them.
export default async function ContinuityPage() {
  if (!SHOW_INTERNAL_SCREENS) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !(CONTINUITY_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const result = await continuityAction({ command: "status", payload: {} });
  const data = result.success ? continuityStatusSchema.safeParse(result.data).data : undefined;
  const signals = data ? orderContinuitySignals(data.signals) : [];
  const attention = signals.filter((s) => s.state === "fail" || s.state === "warn");
  return <div className="space-y-5">
    <PageHeader title="Business continuity" description="Backups, recovery drills and what keeps the floor working through an outage."
      actions={<div className="flex flex-wrap gap-3 text-sm font-bold">
        <Link href="/settings/continuity/weekly" className="underline">Weekly copy</Link>
        <Link href="/settings/continuity/backups" className="underline">Backups</Link>
        <Link href="/settings/continuity/drills" className="underline">Recovery drills</Link>
        <Link href="/settings/system-health" className="underline">System health</Link></div>} />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>Continuity could not be read. Refresh and retry.</p> : <>
      <section aria-labelledby="h-obj" className={`rounded-2xl border p-4 text-sm ${data.objectives.demonstrated ? "border-emerald-200 bg-emerald-50 text-emerald-950" : "border-amber-300 bg-amber-50 text-amber-950"}`}>
        <h2 id="h-obj" className="font-bold">Recovery objectives ({data.objectives.status === "proposed" ? "proposed, awaiting management approval" : "approved"})</h2>
        <p className="mt-1">At most {data.objectives.rpo_minutes / 60} hours of data lost (RPO) and the system back within {data.objectives.rto_minutes / 60} hours (RTO).</p>
        <p className="mt-1 font-semibold">{data.objectives.demonstrated
          ? "A restore drill confirmed by a second person measured both within target."
          : "Not demonstrated. No confirmed restore drill has measured them, so they are not claimed as met."}</p>
      </section>
      <p role="status" className={`rounded-2xl border p-4 text-sm font-semibold ${attention.length ? "border-amber-300 bg-amber-50 text-amber-950" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}>
        {attention.length ? `${attention.length} of ${signals.length} continuity checks need attention.` : `All ${signals.length} continuity checks are within their limits.`} Read {new Date(data.read_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}.</p>
      {data.compatibility.missing.length ? <p role="alert" className="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm font-semibold text-rose-900">
        This deployment calls {data.compatibility.missing.length} database function(s) the database does not have: {data.compatibility.missing.join(", ")}. Apply the pending migrations or roll the application back.</p> : null}
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{signals.map((s) => <li key={s.key} className={`rounded-2xl border p-4 ${STATE_STYLE[s.state]}`}>
        <div className="flex items-start justify-between gap-2"><p className="font-semibold">{s.label}</p>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${BADGE[s.state]}`}>{STATE_LABEL[s.state]}</span></div>
        <p className="mt-1 text-sm text-slate-700">{s.detail}</p>
        {s.href && s.href !== "/settings/continuity" ? <Link href={s.href} className="mt-2 inline-block text-sm font-semibold underline">Open</Link> : null}
      </li>)}</ul>
    </>}
    <section aria-labelledby="h-cap" className="space-y-2">
      <h2 id="h-cap" className="text-sm font-bold uppercase tracking-wide text-slate-600">What is in place (§52)</h2>
      <ul className="space-y-2">{CONTINUITY_CAPABILITIES.map((c) => <li key={c.key} className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">
        <div className="flex flex-wrap items-center gap-2"><span className="font-semibold">{c.label}</span>
          <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${CAPABILITY[c.state][1]}`}>{CAPABILITY[c.state][0]}</span></div>
        <p className="mt-1 text-slate-700">{c.detail}</p>
      </li>)}</ul>
      <p className="text-sm text-slate-600">Step-by-step procedures: <code>docs/final-development/12_DISASTER_RECOVERY_RUNBOOK.md</code>. Deployment and rollback: <code>11_MIGRATION_AND_DEPLOYMENT_PLAN.md</code>.</p>
    </section>
  </div>;
}
