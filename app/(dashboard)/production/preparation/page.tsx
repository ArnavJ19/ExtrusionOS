import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { PreparationLeadTimesForm } from "@/components/modules/production/preparation-lead-times";
import { getSessionContext } from "@/lib/auth";
import { preparationAction } from "@/lib/actions/preparation-deadlines";
import { canReadOrchestration } from "@/lib/workflow/orchestration";
import { routeLabel, statusLabel, type DeadlineRow } from "@/lib/workflow/preparation-deadlines";

const GROUPS = [
  { key: "late", title: "Late", tone: "border-red-200 bg-red-50" },
  { key: "due_within_24h", title: "Prepare within 24 hours", tone: "border-amber-200 bg-amber-50" },
  { key: "lead_time_not_set", title: "Lead time not set", tone: "border-slate-200 bg-slate-50" },
  { key: "on_hold", title: "Job on hold", tone: "border-slate-200 bg-white" },
  { key: "on_track", title: "On track", tone: "border-emerald-200 bg-emerald-50" }
] as const;
const LIMIT = 10;

const when = (value: string | null | undefined) => value
  ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

function Component({ name, c }: { name: string; c: DeadlineRow["billet"] }) {
  return (
    <p><b>{name}:</b> {statusLabel(c.status)} · {routeLabel(c.route)}
      {c.hours !== null && c.hours !== undefined && c.status !== "ready" ? ` · ${c.hours} h` : ""}{c.deadline ? ` · start by ${when(c.deadline)}` : ""}</p>
  );
}

export default async function PreparationDeadlinesPage() {
  const context = await getSessionContext();
  if (context.dealerId || !canReadOrchestration(context.role)) redirect("/production");
  const result = await preparationAction({ command: "deadlines.list" });
  if (!result.success) {
    return <div className="space-y-4"><PageHeader title="Preparation deadlines" />
      <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{result.error}</p></div>;
  }
  const data = result.data;
  return (
    <div className="space-y-5">
      <PageHeader title="Preparation deadlines"
        description="When billets and dies must start being prepared for each scheduled press job: planned start − preparation time − risk buffer. Re-evaluated whenever the schedule, stock or die preparation changes." />
      <p className="text-sm text-slate-600">The top-five billet and top-three die queue triggers still apply as before; these deadlines add a time basis for jobs further down the queue.
        {" "}Die preheat soak: {data.preheat_soak_hours === null ? "no approved preheat standard" : `${data.preheat_soak_hours} h from the approved standard`}
        {" "}(<Link className="font-semibold underline" href="/settings/orchestration">preheat standards</Link>).</p>
      {data.rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600">No production job is on the press schedule.</p> : null}
      {GROUPS.map(group => {
        const rows = data.rows.filter(r => r.overall === group.key);
        if (!rows.length) return null;
        return (
          <section key={group.key} className={`space-y-2 rounded-2xl border p-4 ${group.tone}`}>
            <h2 className="font-bold">{group.title} <span className="text-sm font-normal text-slate-600">({rows.length})</span></h2>
            <ul className="space-y-2 text-sm">
              {rows.slice(0, LIMIT).map(r => (
                <li key={r.production_job_id} className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                  <p className="font-semibold"><Link className="underline" href={`/production/${r.production_job_id}`}>{r.job_number ?? "Job"}</Link>
                    {" "}· press queue #{r.queue_rank} · starts {when(r.planned_start_at)}</p>
                  <Component name="Billets" c={r.billet} />
                  <Component name="Die" c={r.die} />
                </li>
              ))}
            </ul>
            {rows.length > LIMIT ? <p className="text-xs text-slate-600">Showing the first {LIMIT} of {rows.length}, earliest start first. <Link className="underline" href="/production/schedule">Open the schedule</Link>.</p> : null}
          </section>
        );
      })}
      <details className="rounded-2xl border border-slate-200 bg-white p-4">
        <summary className="cursor-pointer font-bold">Preparation lead times</summary>
        <div className="mt-3"><PreparationLeadTimesForm values={data.lead_times} canEdit={data.can_edit} /></div>
      </details>
    </div>
  );
}
