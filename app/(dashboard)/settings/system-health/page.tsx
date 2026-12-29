import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { SystemHealth } from "@/components/modules/fs-batch4/system-health";
import { getSessionContext } from "@/lib/auth";
import { operationsHealthAction } from "@/lib/actions/operations-health";
import { AREA_LABEL, HEALTH_AREAS, OPERATIONS_HEALTH_ROLES, operationsHealthSchema, orderSignals } from "@/lib/operations/health";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const STATE_STYLE = { fail: "border-rose-300 bg-rose-50", warn: "border-amber-300 bg-amber-50", unknown: "border-slate-200 bg-slate-50", ok: "border-slate-200 bg-white" } as const;
const STATE_LABEL = { fail: "Act now", warn: "Check", unknown: "Not measured", ok: "OK" } as const;
const BADGE = { fail: "bg-rose-600 text-white", warn: "bg-amber-500 text-white", unknown: "bg-slate-300 text-slate-800", ok: "bg-emerald-100 text-emerald-900" } as const;

// FS-07 + Phase 16 (§51): one place for the owner and admin to see what is broken now, worst first, each signal
// read from its source record and linked to where it is fixed. Job runs and recent errors follow below.
export default async function SystemHealthPage() {
  const context = await getSessionContext();
  if (context.dealerId || !(OPERATIONS_HEALTH_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const result = await operationsHealthAction({ command: "health", payload: {} });
  const data = result.success ? operationsHealthSchema.safeParse(result.data).data : undefined;
  const signals = data ? orderSignals(data.signals) : [];
  const attention = signals.filter((s) => s.state === "fail" || s.state === "warn");
  return <div className="space-y-5">
    <PageHeader title="System health" description="What is failing or falling behind now, worst first, then job runs and errors."
      actions={<div className="flex flex-wrap gap-3 text-sm font-bold">
        <Link href="/settings/system-health/incidents" className="underline">Incidents</Link>
        <Link href="/settings/system-health/latency" className="underline">Database call times</Link>
        <Link href="/settings/continuity" className="underline">Business continuity</Link>
        <Link href="/settings/about" className="underline">Release identity</Link>
        <Link href="/settings" className="underline">Settings</Link></div>} />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>Health could not be read. Refresh and retry.</p> : <>
      <p role="status" className={`rounded-2xl border p-4 text-sm font-semibold ${attention.length ? "border-amber-300 bg-amber-50 text-amber-950" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}>
        {attention.length ? `${attention.length} of ${signals.length} signals need attention.` : `All ${signals.length} signals are within their limits.`} Read {new Date(data.read_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}.</p>
      {HEALTH_AREAS.filter((area) => signals.some((s) => s.area === area)).map((area) => <section key={area} aria-labelledby={`h-${area}`} className="space-y-2">
        <h2 id={`h-${area}`} className="text-sm font-bold uppercase tracking-wide text-slate-600">{AREA_LABEL[area]}</h2>
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{signals.filter((s) => s.area === area).map((s) => <li key={s.key} className={`rounded-2xl border p-4 ${STATE_STYLE[s.state]}`}>
          <div className="flex items-start justify-between gap-2"><p className="font-semibold">{s.label}</p>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${BADGE[s.state]}`}>{STATE_LABEL[s.state]}</span></div>
          <p className="mt-1 text-sm text-slate-700">{s.detail}</p>
          <div className="mt-2 flex flex-wrap gap-3 text-sm">
            {s.href ? <Link href={s.href} className="font-semibold underline">Open</Link> : null}
            {s.state === "fail" || s.state === "warn" ? <Link href={`/settings/system-health/incidents?signal=${s.key}`} className="underline">Record an incident</Link> : null}</div>
        </li>)}</ul></section>)}
      <section aria-labelledby="h-perf" className="space-y-2"><h2 id="h-perf" className="text-sm font-bold uppercase tracking-wide text-slate-600">Database structure</h2>
        <ul className="space-y-2">{data.checks.map((c) => <li key={c.key} className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">
          <span className={`mr-2 rounded-full px-2 py-0.5 text-xs font-bold ${c.state === "pass" ? BADGE.ok : BADGE.fail}`}>{c.state === "pass" ? "Pass" : `${c.count} found`}</span>{c.detail}
          {c.objects.length ? <details className="mt-2"><summary className="cursor-pointer font-semibold">Show</summary><ul className="mt-1 list-disc pl-5 text-xs">{c.objects.map((o) => <li key={o}>{o}</li>)}</ul></details> : null}
        </li>)}</ul></section>
    </>}
    <section id="activity" aria-label="Job runs and errors"><SystemHealth /></section>
  </div>;
}
