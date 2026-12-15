import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { ThresholdsForm } from "@/components/modules/intelligence/thresholds-form";
import { getSessionContext } from "@/lib/auth";
import { intelligenceAction } from "@/lib/actions/operational-intelligence";
import { INTELLIGENCE_READERS, frameworkSchema, freshness, thresholdsSchema } from "@/lib/intelligence/operational";

const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const when = (v: string | null) => v ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "never";

// Phase 12 §37: one operational intelligence framework over the scheduled jobs, proposals, exception register and the
// recommendation detectors, grouped into 15 domains, with each job's last run and whether it is fresh.
export default async function IntelligenceFrameworkPage() {
  const context = await getSessionContext();
  if (context.dealerId || !(INTELLIGENCE_READERS as readonly string[]).includes(context.role)) redirect("/dashboard");
  const [result, settingsResult] = await Promise.all([intelligenceAction({ command: "framework" }),
    context.role === "owner" ? intelligenceAction({ command: "settings" }) : Promise.resolve(null)]);
  const data = result.success ? frameworkSchema.safeParse(result.data).data : undefined;
  const settings = settingsResult?.success ? thresholdsSchema.safeParse(settingsResult.data).data : undefined;
  const stale = data?.domains.flatMap((d) => d.jobs).filter((j) => !j.fresh) ?? [];
  return <div className="space-y-5">
    <PageHeader title="Operational intelligence" description="Every scheduled check, proposal and exception in one place, by area of the business, with recommendations computed from current records."
      actions={<><Link href="/insights/intelligence/recommendations" className="text-sm font-bold underline">Recommendations</Link>
        {["owner", "admin"].includes(context.role) ? <> <Link href="/ai/governance" className="text-sm font-bold underline">AI governance</Link> <Link href="/automation" className="text-sm font-bold underline">Scheduled jobs</Link></> : null}</>} />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>The framework could not be read. Refresh and retry.</p> : <>
      <p className="text-sm text-slate-600">Read {freshness(data.read_at)}. {stale.length ? <span className="font-semibold text-amber-800">{stale.length} scheduled job(s) have not run successfully on time.</span> : "Every scheduled job ran on time."}</p>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {data.domains.map((d) => {
          const open = d.detectors.reduce((sum, x) => sum + (x.count ?? 0), 0);
          return <section key={d.domain} className={`${box} space-y-3`} aria-labelledby={`d-${d.domain}`}>
            <div className="flex items-baseline justify-between gap-2"><h2 id={`d-${d.domain}`} className="font-bold">{d.label}</h2>
              {d.detectors.length ? <Link className="text-sm font-semibold underline" href={`/insights/intelligence/recommendations?domain=${d.domain}`}>{open} open</Link> : null}</div>
            {d.detectors.length ? <ul className="space-y-1 text-sm">{d.detectors.map((x) => <li key={x.kind} className="flex justify-between gap-2">
              <span>{x.title}</span><span className="font-semibold">{x.restricted ? "finance only" : x.count}</span></li>)}</ul>
              : <p className="text-sm text-slate-500">No recommendation detector; covered by the scheduled checks below.</p>}
            <p className="text-xs text-slate-600">{d.open_proposals} proposal(s) waiting · {d.open_exceptions} open exception(s)</p>
            {d.jobs.length ? <ul className="space-y-1 border-t pt-2 text-xs">{d.jobs.map((j) => <li key={j.job_key} className="flex justify-between gap-2">
              <span>{j.label ?? j.job_key} <span className="text-slate-500">({j.schedule})</span></span>
              <span className={j.fresh ? "text-emerald-800" : "font-semibold text-amber-800"}>{j.fresh ? "on time" : j.last_status === "succeeded" ? `late, last ${when(j.last_finished_at)}` : j.last_status ? `${j.last_status}, ${when(j.last_finished_at)}` : "never run"}</span></li>)}</ul> : null}
          </section>;
        })}
      </div>
      {settings ? <section className={`${box} space-y-3`} aria-labelledby="thresholds-heading">
        <h2 id="thresholds-heading" className="font-bold">Recommendation thresholds</h2>
        <ThresholdsForm values={settings} />
      </section> : null}
    </>}
  </div>;
}
