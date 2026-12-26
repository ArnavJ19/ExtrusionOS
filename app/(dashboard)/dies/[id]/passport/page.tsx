import { machineIdentities } from "@/lib/data/record-reads";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import {
  ApprovalForm, CloseFailure, FailureForm, FitnessCheck, FitnessView, ObservationForm, PassportSummary, RevokeApproval,
} from "@/components/modules/dies/engineering";
import { box, day, when } from "@/components/modules/dies/engineering-display";
import { getSessionContext } from "@/lib/auth";
import { dieEngineeringAction } from "@/lib/actions/die-engineering";
import {
  APPROVAL_LABEL, DIE_ENGINEERS, DIE_PASSPORT_READERS, DIE_RECORDERS, FAILURE_LABEL, OUTCOME_LABEL, SOURCE_LABEL, STATUS_LABEL, WORK_ORDER_PLANNERS, inr,
  passportSchema,
} from "@/lib/dies/engineering";
import { createClient } from "@/lib/supabase/server";

const has = (list: readonly string[], role: string) => list.includes(role);
const text = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v));

export default async function DiePassportPage({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !has(DIE_PASSPORT_READERS, context.role)) redirect("/dies");
  const id = z.string().guid().safeParse((await params).id).data;
  if (!id) notFound();
  const recorder = has(DIE_RECORDERS, context.role);
  const db = await createClient();
  const [result, machines, trials, jobs] = await Promise.all([
    dieEngineeringAction({ command: "passport", die_id: id }),
    machineIdentities(db, context.companyId).eq("is_active", true).order("machine_name").limit(100),
    recorder ? db.from("die_trials").select("id,trial_date,trial_result").eq("company_id", context.companyId).eq("die_id", id).order("trial_date", { ascending: false }).limit(50) : null,
    recorder ? db.from("production_jobs").select("id,job_number,planned_date").eq("company_id", context.companyId).eq("die_id", id).order("planned_date", { ascending: false }).limit(50) : null,
  ]);
  if (!result.success) {
    return <div className="space-y-5"><PageHeader title="Die engineering passport" backHref={`/dies/${id}`} backLabel="Die" />
      <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{result.error}</p></div>;
  }
  const passport = passportSchema.safeParse(result.data);
  if (!passport.success) {
    return <div className="space-y-5"><PageHeader title="Die engineering passport" backHref={`/dies/${id}`} backLabel="Die" />
      <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">The passport could not be read. Refresh and retry.</p></div>;
  }
  const p = passport.data; const ident = p.identity;
  const machineOptions = (machines?.data ?? []).map((m) => ({ id: m.id, label: m.machine_name ?? m.id.slice(0, 8) }));
  const trialOptions = (trials?.data ?? []).map((t) => ({ id: t.id, label: `${t.trial_date ?? "Undated"} · ${t.trial_result ?? "—"}` }));
  const jobOptions = (jobs?.data ?? []).map((j) => ({ id: j.id, label: `${j.job_number ?? j.id.slice(0, 8)}${j.planned_date ? ` · ${j.planned_date}` : ""}` }));
  const identityRows: [string, string][] = [
    ["Status", text(ident.status?.replace(/_/g, " "))], ["Type", text(ident.die_type?.replace(/_/g, " "))], ["Profile", ident.profile ? `${ident.profile.code ?? ""} ${ident.profile.name ?? ""}`.trim() : "—"],
    ["Ownership", text(ident.ownership?.replace(/_/g, " "))], ["Customer", text(ident.customer?.name)], ["Drawing revision", `${text(ident.drawing.revision)} (${text(ident.drawing.approval_status)})`],
    ["Supplier", text(ident.supplier)], ["Manufactured", day(ident.manufacturing_date)], ["Received", day(ident.receipt_date)], ["Steel grade", text(ident.steel_grade)],
    ["Cavities / holes", `${text(ident.cavities)} / ${text(ident.holes)}`], ["Hardness before / after nitriding", `${text(ident.hardness_before_nitriding)} / ${text(ident.hardness_after_nitriding)}`],
    ...Object.entries(ident.construction).filter(([, v]) => v !== null && v !== "").map(([k, v]) => [k.replace(/_/g, " "), text(v)] as [string, string]),
  ];
  const c = p.connections;
  return <div className="space-y-5">
    <PageHeader title={`Die ${ident.die_number}: engineering passport`} description="Identity, approvals, trials, usage, corrections, nitriding, failures, maintenance and where the die is needed next."
      backHref={`/dies/${id}`} backLabel="Die" actions={has(WORK_ORDER_PLANNERS, context.role)
        ? <Link className="rounded-xl border bg-white px-4 py-2 text-sm font-bold" href={`/maintenance/work-orders/new?asset=die&die=${id}`}>Raise a work order</Link> : null} />

    <section className={`${box} space-y-3`}><h2 className="font-bold">Fitness to run</h2><FitnessView fitness={c.fitness} /></section>
    {has(DIE_PASSPORT_READERS, context.role) ? <FitnessCheck dieId={id} machines={machineOptions} /> : null}

    <section className={`${box} space-y-3`}>
      <h2 className="font-bold">Where this die is needed</h2>
      <div className="grid gap-4 md:grid-cols-3">
        <div className="min-w-0"><h3 className="text-sm font-bold">Planned jobs</h3>{c.planned_jobs.length ? <ul className="text-sm">{c.planned_jobs.map((j) =>
          <li key={j.id}><Link className="underline" href={`/production/${j.id}`}>{j.job_number ?? j.id.slice(0, 8)}</Link> · {j.status.replace(/_/g, " ")} · {day(j.planned_date)}{j.machine ? ` · ${j.machine}` : ""}</li>)}</ul>
          : <p className="text-sm text-slate-500">None planned.</p>}</div>
        <div className="min-w-0"><h3 className="text-sm font-bold">Open quotations</h3>{c.open_quotes.length ? <ul className="text-sm">{c.open_quotes.map((q) =>
          <li key={q.id}><Link className="underline" href={`/quotes/${q.id}`}>{q.quote_number ?? q.id.slice(0, 8)}</Link> · {q.status.replace(/_/g, " ")}</li>)}</ul>
          : <p className="text-sm text-slate-500">None open.</p>}</div>
        <div className="min-w-0"><h3 className="text-sm font-bold">Open NCRs</h3>{c.open_ncrs.length ? <ul className="text-sm">{c.open_ncrs.map((n) =>
          <li key={n.id}>{n.ncr_number ?? n.id.slice(0, 8)} · {n.status}</li>)}</ul> : <p className="text-sm text-slate-500">None open.</p>}</div>
      </div>
    </section>

    <section className={`${box} space-y-3`}><h2 className="font-bold">Usage and life</h2><PassportSummary passport={p} />
      {p.performance.weight && typeof p.performance.weight.state === "string" ? <p className="text-sm">Section weight: {String(p.performance.weight.state).replace(/_/g, " ")}
        {p.performance.weight.drift_percent !== null && p.performance.weight.drift_percent !== undefined ? ` (${String(p.performance.weight.drift_percent)}% from master)` : ""}.
        {" "}<Link className="underline" href="/dies/weight-drift">Section weight</Link></p> : null}
      <p className="text-xs text-slate-500">{p.performance.basis}</p></section>

    {p.cost ? <section className={`${box} space-y-2`}><h2 className="font-bold">Cost and amortization</h2>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">{([["Die cost", inr(p.cost.die_cost)], ["Development cost", inr(p.cost.development_cost)],
        ["Corrections", inr(p.cost.corrections_cost)], ["Failure repairs", inr(p.cost.failure_repair_cost)], ["Completed work orders", inr(p.cost.maintenance_cost)],
        ["Total", inr(p.cost.total_cost)], ["Cost per manufactured tonne", inr(p.cost.cost_per_tonne)],
        ["Amortization", `${p.cost.amortization.status.replace(/_/g, " ")}${p.cost.amortization.amortized_amount !== undefined && p.cost.amortization.amortized_amount !== null
          ? ` · ${inr(p.cost.amortization.amortized_amount)} amortized, ${inr(p.cost.amortization.remaining_amount ?? null)} remaining` : ""}`]] as [string, string][]).map(([k, v]) =>
        <div key={k} className="flex min-w-0 justify-between gap-3 border-b border-slate-100 py-1"><dt className="text-slate-500">{k}</dt><dd className="min-w-0 break-words text-right font-semibold">{v}</dd></div>)}</dl>
      <p className="text-xs text-slate-500">{p.cost.basis}</p></section> : null}

    <section className={`${box} space-y-2`}><h2 className="font-bold">Identity and construction</h2>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">{identityRows.map(([k, v]) => <div key={k} className="flex min-w-0 justify-between gap-3 border-b border-slate-100 py-1">
        <dt className="capitalize text-slate-500">{k}</dt><dd className="min-w-0 break-words text-right font-semibold">{v}</dd></div>)}</dl>
      {ident.legacy_press_compatibility ? <p className="text-sm">Press compatibility noted on the die: {ident.legacy_press_compatibility}</p> : null}</section>

    <section className={`${box} space-y-2`}><h2 className="font-bold">Approvals</h2>
      {p.approvals.length ? <ul>{p.approvals.map((a) => <li key={a.id} className="space-y-1 border-t py-2 first:border-t-0">
        <p className="font-semibold">{APPROVAL_LABEL[a.kind]}: {a.kind === "press" ? a.machine : a.kind === "alloy" ? a.alloy
          : `${a.billet_diameter_mm} mm${a.billet_length_min_mm || a.billet_length_max_mm ? `, ${a.billet_length_min_mm ?? "—"}–${a.billet_length_max_mm ?? "—"} mm long` : ""}`}</p>
        <p className="text-sm text-slate-700">{a.note}{a.trial_date ? ` · trial ${a.trial_date} (${a.trial_result})` : " · no trial linked"}</p>
        <p className="text-xs text-slate-500">{a.approved_by ?? "—"} · {when(a.approved_at)}</p>
        {has(DIE_ENGINEERS, context.role) ? <RevokeApproval id={a.id} /> : null}</li>)}</ul>
        : <p className="text-sm text-slate-500">No press, alloy or billet approval is recorded. Fitness checks mention it but do not block.</p>}</section>
    {has(DIE_ENGINEERS, context.role) ? <ApprovalForm dieId={id} machines={machineOptions} trials={trialOptions} /> : null}

    <section className={`${box} space-y-2`}><h2 className="font-bold">Trials</h2>
      {p.trials.length ? <div className="overflow-x-auto"><table className="w-full min-w-[34rem] text-left text-sm"><thead><tr className="text-xs uppercase text-slate-500">
        <th>Date</th><th>Result</th><th>Press</th><th>Alloy</th><th>Recovery %</th><th>Dimensions</th></tr></thead><tbody>{p.trials.map((t) =>
        <tr key={String(t.id)} className="border-t"><td>{day(t.trial_date as string | null)}</td><td>{text(t.trial_result)}</td><td>{text(t.trial_press)}</td>
          <td>{text(t.trial_billet_alloy)}</td><td>{text(t.trial_recovery_percent)}</td><td>{text(t.dimensional_status)}</td></tr>)}</tbody></table></div>
        : <p className="text-sm text-slate-500">No trials recorded.</p>}</section>

    <section className={`${box} space-y-2`}><h2 className="font-bold">Dimensional observations</h2>
      <p className="text-sm">{p.observations.total} recorded, {p.observations.out_of_tolerance} out of tolerance.</p>
      {p.observations.rows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[34rem] text-left text-sm"><thead><tr className="text-xs uppercase text-slate-500">
        <th>When</th><th>Characteristic</th><th>Nominal</th><th>Tolerance</th><th>Measured</th><th>Result</th></tr></thead><tbody>{p.observations.rows.map((o) =>
        <tr key={o.id} className="border-t"><td>{when(o.recorded_at)}</td><td>{o.characteristic}{o.job_number ? ` · ${o.job_number}` : ""}</td><td>{o.nominal_mm}</td>
          <td>−{o.lower_tolerance_mm} / +{o.upper_tolerance_mm}</td><td>{o.observed_mm}</td>
          <td className={o.within_tolerance ? "text-emerald-800" : "font-bold text-rose-800"}>{o.within_tolerance ? "Within" : "Out of tolerance"}</td></tr>)}</tbody></table></div> : null}</section>
    {recorder ? <ObservationForm dieId={id} jobs={jobOptions} trials={trialOptions} /> : null}

    <section className={`${box} space-y-2`}><h2 className="font-bold">Corrections and polishing</h2>
      <p className="text-sm">{p.corrections.total} recorded.</p>
      {p.corrections.rows.length ? <ul className="text-sm">{p.corrections.rows.map((r) => <li key={String(r.id)} className="border-t py-1 first:border-t-0">
        {day(r.correction_date as string | null)} · {text(r.correction_type)} · {text(r.correction_reason)} · {text(r.result_status)}
        {r.polishing_details ? ` · polishing: ${String(r.polishing_details)}` : ""}{p.can_see_cost && r.cost !== undefined && r.cost !== null ? ` · ${inr(Number(r.cost))}` : ""}</li>)}</ul> : null}</section>

    <section className={`${box} space-y-2`}><h2 className="font-bold">Nitriding</h2>
      {p.nitriding.length ? <ul className="text-sm">{p.nitriding.map((n) => <li key={String(n.id)} className="border-t py-1 first:border-t-0">
        Cycle {text(n.nitriding_cycle_number)} · {day(n.nitriding_date as string | null)} · {text(n.nitriding_vendor)} · surface hardness {text(n.surface_hardness)}
        · {text(n.tons_since_last_nitriding)} t since previous</li>)}</ul> : <p className="text-sm text-slate-500">No nitriding recorded.</p>}</section>

    <section className={`${box} space-y-2`}><h2 className="font-bold">Failures</h2>
      {p.failures.length ? <ul>{p.failures.map((f) => <li key={f.id} className="space-y-1 border-t py-2 first:border-t-0">
        <p className="font-semibold">{FAILURE_LABEL[f.failure_mode]} · {when(f.occurred_at)} {f.closed_at ? <span className="text-xs font-normal text-slate-500">· closed: {OUTCOME_LABEL[f.outcome as keyof typeof OUTCOME_LABEL] ?? f.outcome}</span>
          : <span className="text-xs font-bold text-rose-800">· open</span>}</p>
        <p className="text-sm text-slate-700">{f.description}</p>
        <p className="text-xs text-slate-500">{f.pushes_at_failure !== null ? `${f.pushes_at_failure.toLocaleString("en-IN")} pushes since new` : "Pushes not known"}{f.machine ? ` · ${f.machine}` : ""}
          {f.job_number ? ` · ${f.job_number}` : ""}{f.close_note ? ` · ${f.close_note}` : ""}{p.can_see_cost && f.repair_cost ? ` · repair ${inr(f.repair_cost)}` : ""}</p>
        {!f.closed_at && has(DIE_ENGINEERS, context.role) ? <CloseFailure id={f.id} canSeeCost={p.can_see_cost} /> : null}</li>)}</ul>
        : <p className="text-sm text-slate-500">No failures recorded.</p>}</section>
    {recorder ? <FailureForm dieId={id} machines={machineOptions} jobs={jobOptions} /> : null}

    <section className={`${box} space-y-2`}><h2 className="font-bold">Maintenance work orders</h2>
      {p.work_orders.length ? <ul className="text-sm">{p.work_orders.map((w) => <li key={w.id} className="border-t py-1 first:border-t-0">
        <Link className="underline" href={`/maintenance/work-orders/${w.id}`}>{w.work_order_number}</Link> · {w.title} · {STATUS_LABEL[w.status] ?? w.status}
        · {SOURCE_LABEL[w.source_kind as keyof typeof SOURCE_LABEL] ?? w.source_kind}{w.technician ? ` · ${w.technician}` : ""}</li>)}</ul>
        : <p className="text-sm text-slate-500">No work orders on this die.</p>}</section>
  </div>;
}
