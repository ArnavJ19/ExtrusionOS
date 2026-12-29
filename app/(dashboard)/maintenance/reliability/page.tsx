import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { LabourRateForm, RaiseFromBreach, RuleProposeForm, RuleRow } from "@/components/modules/dies/engineering";
import { box } from "@/components/modules/dies/engineering-display";
import { getSessionContext } from "@/lib/auth";
import { dieEngineeringAction } from "@/lib/actions/die-engineering";
import {
  CONFIDENCE_LABEL, DIE_ENGINEERS, FAILURE_LABEL, MAINTENANCE_READERS, METRIC_LABEL, WORK_ORDER_PLANNERS, conditionsSchema, inr, kg, reliabilitySchema,
  ruleListSchema, thresholdProposal,
} from "@/lib/dies/engineering";
import { canUseImprovementAction } from "@/lib/workflow/improvement";
import { createClient } from "@/lib/supabase/server";

const PERIODS = [90, 180, 365] as const;
const Alert = ({ text }: { text: string }) => <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{text}</p>;

export default async function ReliabilityPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(MAINTENANCE_READERS as readonly string[]).includes(context.role)) redirect("/dashboard");
  const requested = (await searchParams).days;
  const days = PERIODS.find((d) => String(d) === requested) ?? 180;
  const owner = context.role === "owner" || context.role === "admin";
  const [rel, cond, rules, setting] = await Promise.all([
    dieEngineeringAction({ command: "reliability", days }), dieEngineeringAction({ command: "conditions" }), dieEngineeringAction({ command: "rule.list" }),
    owner ? (await createClient()).from("maintenance_cost_settings").select("labour_rate_per_hour").eq("company_id", context.companyId).maybeSingle() : null,
  ]);
  const r = rel.success ? reliabilitySchema.safeParse(rel.data).data : undefined;
  const breaches = cond.success ? conditionsSchema.safeParse(cond.data).data?.breaches : undefined;
  const ruleRows = rules.success ? ruleListSchema.safeParse(rules.data).data : undefined;
  const engineer = (DIE_ENGINEERS as readonly string[]).includes(context.role);
  const planner = (WORK_ORDER_PLANNERS as readonly string[]).includes(context.role);
  const canPropose = canUseImprovementAction(context.role, "threshold.propose");
  return <div className="space-y-5">
    <PageHeader title="Reliability and condition rules" description="Breakdown frequency and repair time, die failures, repeat faults, recovery trends and nitriding intervals, each with how much evidence it rests on."
      backHref="/maintenance" backLabel="Maintenance" actions={<Link className="rounded-xl border bg-white px-4 py-2 text-sm font-bold" href="/maintenance/work-orders">Work orders</Link>} />
    <nav aria-label="Period" className="flex flex-wrap gap-2">{PERIODS.map((d) => <Link key={d} aria-current={d === days ? "page" : undefined} href={`/maintenance/reliability?days=${d}`}
      className={`inline-flex min-h-10 items-center rounded-xl px-3 text-sm font-semibold ${d === days ? "bg-neutral-950 text-white" : "border border-neutral-300 bg-white"}`}>Last {d} days</Link>)}</nav>

    <section className={`${box} space-y-3`}><h2 className="font-bold">Condition rules reached</h2>
      {!cond.success ? <Alert text={cond.error} /> : !breaches ? <Alert text="The conditions could not be read." /> : breaches.length === 0
        ? <p className="text-sm text-slate-500">No die or machine has reached an approved rule.</p>
        : <ul>{breaches.map((b) => <li key={`${b.rule_id}:${b.asset_id}:${b.asset_label}`} className="flex flex-wrap items-start justify-between gap-3 border-t py-3 first:border-t-0">
          <div className="min-w-0 flex-1 basis-64"><p className="font-semibold">{b.asset_kind === "die" ? <Link className="underline" href={`/dies/${b.asset_id}/passport`}>{b.asset_label}</Link> : b.asset_label}
            <span className="font-normal text-slate-500"> · {METRIC_LABEL[b.metric].label} ≥ {b.threshold}</span></p><p className="text-sm text-slate-700">{b.evidence}</p></div>
          {planner ? <RaiseFromBreach breach={b} /> : b.open_work_order ? <span className="text-sm">{b.open_work_order.number}</span> : null}</li>)}</ul>}
    </section>

    {!rel.success ? <Alert text={rel.error} /> : !r ? <Alert text="The reliability figures could not be read." /> : <>
      <section className={`${box} space-y-3`}><h2 className="font-bold">Machines</h2>
        {r.machines.length ? <div className="overflow-x-auto"><table className="w-full min-w-[40rem] text-left text-sm"><thead><tr className="text-xs uppercase text-slate-500">
          <th>Machine</th><th>Breakdowns</th><th>MTBF</th><th>MTTR</th><th>Downtime</th>{r.can_see_cost ? <th>Maintenance cost</th> : null}<th>Evidence</th></tr></thead>
          <tbody>{r.machines.map((m) => <tr key={m.machine_id} className="border-t"><td className="py-1 font-semibold">{m.machine ?? "—"}</td><td>{m.incidents}</td>
            <td>{m.mtbf_hours === null ? "—" : `${m.mtbf_hours} h`}</td><td>{m.mttr_hours === null ? "—" : `${m.mttr_hours} h`}</td><td>{m.downtime_hours ?? 0} h</td>
            {r.can_see_cost ? <td>{inr(m.maintenance_cost)}</td> : null}<td className="text-xs">{CONFIDENCE_LABEL[m.confidence] ?? m.confidence}</td></tr>)}</tbody></table></div>
          : <p className="text-sm text-slate-500">No breakdowns recorded in the period.</p>}
        <p className="text-xs text-slate-500">{r.mtbf_basis}</p></section>

      <section className={`${box} space-y-3`}><h2 className="font-bold">Die failures</h2>
        {r.dies.length ? <div className="overflow-x-auto"><table className="w-full min-w-[34rem] text-left text-sm"><thead><tr className="text-xs uppercase text-slate-500">
          <th>Die</th><th>In period</th><th>Since new</th><th>Pushes per failure</th><th>Time to close</th><th>Evidence</th></tr></thead>
          <tbody>{r.dies.map((d) => <tr key={d.die_id} className="border-t"><td className="py-1"><Link className="font-semibold underline" href={`/dies/${d.die_id}/passport`}>{d.die_number}</Link></td>
            <td>{d.failures}</td><td>{d.failures_since_new}</td><td>{d.pushes_per_failure === null ? "—" : d.pushes_per_failure.toLocaleString("en-IN")}</td>
            <td>{d.mttr_hours === null ? "—" : `${d.mttr_hours} h`}</td><td className="text-xs">{CONFIDENCE_LABEL[d.confidence] ?? d.confidence}</td></tr>)}</tbody></table></div>
          : <p className="text-sm text-slate-500">No die failures recorded in the period.</p>}</section>

      <section className={`${box} space-y-3`}><h2 className="font-bold">Repeat faults</h2>
        {r.recurring.machines.length || r.recurring.dies.length ? <ul className="space-y-2 text-sm">
          {r.recurring.machines.map((m) => <li key={`${m.machine_id}:${m.category}`}><span className="font-semibold">{m.machine ?? "—"}</span>: {m.occurrences} {m.category} breakdowns
            {m.root_causes?.length ? <span className="text-slate-600"> · causes recorded: {m.root_causes.join("; ")}</span> : <span className="text-slate-500"> · no root cause recorded</span>}</li>)}
          {r.recurring.dies.map((d) => <li key={`${d.die_id}:${d.failure_mode}`}><Link className="font-semibold underline" href={`/dies/${d.die_id}/passport`}>{d.die_number}</Link>: {d.occurrences} × {FAILURE_LABEL[d.failure_mode as keyof typeof FAILURE_LABEL] ?? d.failure_mode}</li>)}
        </ul> : <p className="text-sm text-slate-500">No machine had three breakdowns of one kind, and no die two failures of one kind, in the period.</p>}</section>

      <section className={`${box} space-y-3`}><h2 className="font-bold">Largest recovery drops</h2>
        {r.recovery_trends.filter((t) => t.change < 0).length ? <ul className="text-sm">{r.recovery_trends.filter((t) => t.change < 0).map((t) => <li key={t.die_id}>
          <Link className="font-semibold underline" href={`/dies/${t.die_id}/passport`}>{t.die_number}</Link>: {t.previous}% → {t.recent}% ({t.change} points)</li>)}</ul>
          : <p className="text-sm text-slate-500">No die&apos;s recovery has fallen.</p>}
        <p className="text-xs text-slate-500">{r.trend_basis}</p></section>

      <section className={`${box} space-y-3`}><h2 className="font-bold">Nitriding interval recommendations</h2>
        {r.intervals.length ? <ul>{r.intervals.map((i) => { const proposal = thresholdProposal(i, r.interval_limitations); return <li key={i.die_type ?? "all"} className="space-y-1 border-t py-3 first:border-t-0">
          <p className="font-semibold capitalize">{i.die_type?.replace(/_/g, " ") ?? "Dies with no type"}</p>
          <p className="text-sm">{i.observations} services · half done by {kg(i.median_kg)}, a quarter by {kg(i.p25_kg)} · {CONFIDENCE_LABEL[i.confidence] ?? i.confidence}</p>
          <p className="text-sm">{i.recommended_warn_at_kg === null ? "No recommendation: fewer than five services." : `Recommended warning at ${kg(i.recommended_warn_at_kg)} since nitriding.`}
            {" "}Current approved threshold: {i.current_warn_at_kg === null ? "none" : kg(i.current_warn_at_kg)}.</p>
          {proposal && canPropose && i.current_warn_at_kg !== i.recommended_warn_at_kg ? <Link className="text-sm font-semibold underline"
            href={`/tasks/improvement/new?${new URLSearchParams({ action: "threshold.propose", ...proposal })}`}>Propose this threshold for approval</Link> : null}
        </li>; })}</ul> : <p className="text-sm text-slate-500">No nitriding with tonnage since the previous service is recorded.</p>}
        <p className="text-xs text-slate-500">{r.interval_limitations} {r.interval_approval}</p></section>
    </>}

    <section className={`${box} space-y-2`}><h2 className="font-bold">Condition rules</h2>
      {!rules.success ? <Alert text={rules.error} /> : !ruleRows ? <Alert text="The rules could not be read." /> : ruleRows.length
        ? <ul>{ruleRows.map((rule) => <RuleRow key={rule.id} rule={rule} actorId={context.userId} canManage={engineer} />)}</ul>
        : <p className="text-sm text-slate-500">No condition rules yet.</p>}</section>
    {engineer ? <RuleProposeForm /> : null}
    {owner ? <section className={`${box} space-y-2`}><h2 className="font-bold">Maintenance labour rate</h2>
      <p className="text-sm text-slate-600">Used to cost labour on work orders completed after it is set. Owner decision D-22 confirms the rate.</p>
      <LabourRateForm current={setting?.data?.labour_rate_per_hour === undefined || setting?.data?.labour_rate_per_hour === null ? null : Number(setting.data.labour_rate_per_hour)} /></section> : null}
  </div>;
}
