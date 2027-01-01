import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { workspaceAction } from "@/lib/actions/workspaces";
import { CONTROL_TOWER_ROLES, controlTowerSchema, formatMetric, metricStateLabel, type ControlTowerMetric } from "@/lib/workspaces/catalog";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const AREAS: Record<string, string> = { production: "Production", inventory: "Material and stock", quality: "Quality", die: "Dies", sales: "Orders", dispatch: "Dispatch", finance: "Money", management: "Decisions and exceptions" };
const STATE_TONE: Record<ControlTowerMetric["state"], string> = {
  measured: "bg-slate-100 text-slate-700", zero: "bg-emerald-100 text-emerald-900", missing: "bg-amber-100 text-amber-900", unavailable: "bg-rose-100 text-rose-900", restricted: "bg-slate-100 text-slate-500"
};
const when = (v: string) => new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
/** How the figure is worked out, without the name of the database function that did it. */
const basisText = (basis: string) => { const text = basis.replace(/^private\.[a-z0-9_]+:\s*/, ""); return /[a-z]+\.[a-z]+_|_[a-z]+\b/.test(text) ? null : text; };

// Phase 13 §42: the management control tower. Every figure links to its records and states whether it is measured,
// measured zero, not recorded, unavailable or restricted; nothing is a placeholder.
export default async function ControlTowerPage() {
  const context = await getSessionContext();
  if (context.dealerId || !(CONTROL_TOWER_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const result = await workspaceAction({ command: "control_tower" });
  const data = result.success ? controlTowerSchema.safeParse(result.data).data : undefined;
  const areas = data ? [...new Set(data.metrics.map((m) => m.area))] : [];
  return <div className="space-y-5">
    <PageHeader title="Control tower" description="Today's factory in one place. Open any figure to see the records behind it."
      actions={<Link href="/workspace" className="text-sm font-bold underline">My workspace</Link>} />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>The control tower could not be read. Refresh and retry.</p> : <>
      <p className="text-sm text-slate-600">Read {when(data.read_at)}. <span className="font-semibold">Measured zero</span>, <span className="font-semibold">not recorded</span> and <span className="font-semibold">unavailable</span> are different: only a measured zero means nothing happened.</p>
      {areas.map((area) => <section key={area} aria-labelledby={`ct-${area}`} className="space-y-2">
        <h2 id={`ct-${area}`} className="text-sm font-black uppercase tracking-wide text-slate-500">{AREAS[area] ?? area}</h2>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{data.metrics.filter((m) => m.area === area).map((m) => <li key={m.key} className="min-w-0">
          <Link href={m.href} className="block h-full rounded-2xl border border-slate-200 bg-white p-4 hover:border-orange/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
            <p className="text-sm font-semibold text-slate-600">{m.label}</p>
            <p className={`mt-1 text-2xl font-black tabular-nums ${m.state === "unavailable" || m.state === "missing" ? "text-slate-500" : ""}`}>{formatMetric(m)}</p>
            <p className="mt-1"><span className={`rounded-full px-2 text-xs font-bold ${STATE_TONE[m.state]}`}>{metricStateLabel(m.state)}</span></p>
            {m.detail ? <p className="mt-2 text-xs text-slate-600 [overflow-wrap:anywhere]">{m.detail}</p> : null}
            {basisText(m.basis) ? <p className="mt-1 text-xs text-slate-500 [overflow-wrap:anywhere]">{basisText(m.basis)}</p> : null}
          </Link></li>)}</ul>
      </section>)}
    </>}
  </div>;
}
