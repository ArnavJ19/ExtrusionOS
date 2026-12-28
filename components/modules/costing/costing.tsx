"use client";

// FS-12 costing spine and FS-123 energy screens. Every figure comes from public.fs_costing (private.fs12_job_costs);
// a job whose cost has a gap is listed with what is missing and kept out of totals, never costed at zero.
import { useAddressFilters } from "@/lib/hooks/use-address-filters";
import { RegisterTools } from "@/components/data/register-tools";
import { useState } from "react";
import Link from "next/link";
import { difference, marginPercent, perKg } from "@/lib/calculations/costing";
import { JOB_SORTS, JOB_STATES, PROFIT_DIMENSIONS, RATE_KINDS } from "@/lib/fs-costing/commands";
import { businessToday } from "@/lib/utils/business-date";
import {
  Empty, Failure, Loading, Message, Missing, Pager, PeriodPicker, Pill, Section, Tile, buttonClass, costWrite, inputClass, inr, kg, pct, perKgText, secondaryClass, useCostRead, useMonthPeriod, type Note
} from "./shared";

type Missing = { reason: string; jobs: number };
type Kpi = { value: number | null; status: string; note: string | null; numerator: number | null; denominator: number | null; jobs?: number; missing_jobs?: number };
type Overview = {
  from: string; to: string; jobs: number; complete_jobs: number; incomplete_jobs: number; good_kg: number; complete_good_kg: number; total_cost: number | null; cost_per_kg: number | null;
  revenue: number | null; invoiced_cost: number | null; components: Record<string, number | null> | null; conversion_kpi: Kpi; missing: Missing[];
  loss_orders: { order_id: string; order_number: string; customer_name: string; kg: number; cost: number; revenue: number; margin: number; margin_percent: number | null }[];
  suggestions: number; rates: { press_rates: number; presses: number }; basis: string;
};

const COMPONENTS: [string, string][] = [["metal", "Metal"], ["conversion", "Press conversion"], ["energy", "Energy"], ["die", "Die"], ["finishing", "Finishing"], ["packing", "Packing"], ["freight", "Freight"], ["other", "Other"], ["scrap_credit", "Scrap credit"]];

export function CostingOverview() {
  const p = useMonthPeriod();
  const { data, error, loading } = useCostRead<Overview>("fs_costing", "overview", { from: p.from, to: p.to }, [p.from, p.to]);
  const conv = data?.conversion_kpi;
  return <div className="space-y-4">
    <Section title="Actual cost this period" description="Jobs completed in the period, costed from what was recorded. Totals count only jobs whose every cost line is known."
      actions={<PeriodPicker {...p} />}>
      {loading && !data ? <Loading what="job costs" /> : null}
      {error ? <Failure text={error} /> : null}
      {data ? <>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Tile label="Jobs costed" value={`${data.complete_jobs} of ${data.jobs}`} sub={`${kg(data.complete_good_kg)} of ${kg(data.good_kg)} good output`} href="/insights/costing/database" />
          <Tile label="Actual cost per kg" value={perKgText(data.cost_per_kg)} sub={data.total_cost === null ? "No job is fully costed yet" : `${inr(data.total_cost)} total`} />
          <Tile label="Margin on invoiced jobs" value={data.revenue === null ? "Not invoiced" : pct(marginPercent(data.revenue, data.invoiced_cost))}
            sub={data.revenue === null ? "Revenue appears when the order is invoiced" : `${inr(data.revenue)} revenue`} href="/insights/costing/profit" />
          <Tile label="Conversion cost per tonne" value={conv?.status === "measured" ? `${inr(conv.value)}/t` : "Not captured"} sub={conv?.note ?? "Press, energy and die cost / good tonnes"}
            tone={conv?.status === "measured" ? undefined : "warn"} href="/insights/kpis" />
        </div>
        {data.components ? <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-sm">
          <thead><tr className="text-left text-xs uppercase text-neutral-500"><th className="py-2">Cost line</th><th className="text-right">Amount</th><th className="text-right">Per good kg</th><th className="text-right">Share</th></tr></thead>
          <tbody>{COMPONENTS.map(([key, label]) => { const amount = data.components?.[key] ?? null; const signed = key === "scrap_credit" && amount !== null ? -amount : amount;
            return <tr key={key} className="border-t border-neutral-100"><td className="py-2 font-semibold">{label}</td><td className="text-right tabular-nums">{inr(signed)}</td>
              <td className="text-right tabular-nums">{perKgText(perKg(signed, data.complete_good_kg))}</td><td className="text-right tabular-nums">{pct(data.total_cost ? (signed ?? 0) * 100 / data.total_cost : null)}</td></tr>; })}</tbody>
        </table></div> : <Empty>No job in the period has a complete cost yet. The list below says what is missing.</Empty>}
        <p className="text-xs text-neutral-500">{data.basis}</p>
      </> : null}
    </Section>
    {data ? <div className="grid gap-4 lg:grid-cols-2">
      <Section title="What stops a job being costed" description="Each reason with the number of jobs it affects. Fix the record and the job is costed on the next read.">
        {data.missing.length ? <ul className="space-y-2">{data.missing.map(m => <li key={m.reason} className="flex items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm">
          <span className="min-w-0 text-amber-950">{m.reason}</span><span className="shrink-0 font-black tabular-nums">{m.jobs}</span></li>)}</ul> : <Empty>Every completed job in the period is fully costed.</Empty>}
        <p className="text-xs text-neutral-600">Press-hour rates are set for {data.rates.press_rates} of {data.rates.presses} presses. <Link className="font-bold underline" href="/insights/costing/rates">Rates</Link></p>
      </Section>
      <Section title="Orders that lost money" description="Fully costed and invoiced orders whose actual cost is above their net invoicing.">
        {data.loss_orders.length ? <ul className="space-y-2">{data.loss_orders.map(o => <li key={o.order_id}><Link href={`/orders/${o.order_id}`} className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm hover:border-rose-400">
          <span className="min-w-0"><span className="font-bold">{o.order_number}</span> <span className="text-neutral-600">{o.customer_name}</span></span>
          <span className="shrink-0 text-right font-black tabular-nums text-rose-800">{inr(o.margin)}<span className="block text-xs font-semibold">{pct(o.margin_percent)}</span></span></Link></li>)}</ul>
          : <Empty>No fully costed, invoiced order lost money in the period.</Empty>}
        {data.suggestions ? <p className="rounded-xl bg-sky-50 px-3 py-2 text-sm text-sky-950">{data.suggestions} profile{data.suggestions === 1 ? " has" : "s have"} ten new measured runs: review the standard recovery. <Link className="font-bold underline" href="/insights/costing/variance">Estimate vs actual</Link></p> : null}
      </Section>
    </div> : null}
  </div>;
}

type JobRow = { job_id: string; job_number: string; completed_on: string; order_id: string | null; order_number: string | null; customer_name: string | null; profile_code: string | null; die_number: string | null;
  machine_name: string | null; good_kg: number; total_cost: number; cost_per_kg: number | null; revenue: number | null; margin: number | null; complete: boolean; missing: string[]; pending: string[] };

export function CostJobsDatabase({ initialState = "all" }: { initialState?: keyof typeof JOB_STATES }) {
  const p = useMonthPeriod();
  const filters = useAddressFilters({ q: "", state: initialState, sort: "completed_on", dir: "desc" });
  const { page, setPage, set } = filters, { q: search, sort, dir: direction } = filters.values;
  const state = filters.values.state in JOB_STATES ? filters.values.state as keyof typeof JOB_STATES : "all";
  const { data, error, loading } = useCostRead<{ rows: JobRow[]; total_count: number }>("fs_costing", "jobs", { from: p.from, to: p.to, search: search || undefined, state, sort, direction, page }, [p.from, p.to, search, state, sort, direction, page]);
  const sortBy = (key: keyof typeof JOB_SORTS) => { if (sort === key) set("dir", direction === "asc" ? "desc" : "asc"); else { set("sort", key); set("dir", "desc"); } };
  const head = (key: keyof typeof JOB_SORTS, right = false) => <th className={right ? "text-right" : ""}><button type="button" onClick={() => sortBy(key)} className="min-h-9 font-bold uppercase">{JOB_SORTS[key]}{sort === key ? (direction === "asc" ? " ↑" : " ↓") : ""}</button></th>;
  return <Section title="Job cost database" description="Every completed job with its actual cost; tap a row for each line and its basis." actions={<PeriodPicker {...p} />}>
    <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
      <label className="text-xs font-semibold">Search<input className={inputClass} value={search} placeholder="Job, order, customer, profile, die or press" onChange={e => { set("q", e.target.value); }} /></label>
      <label className="text-xs font-semibold">Show<select className={inputClass} value={state} onChange={e => { set("state", e.target.value); }}>
        {Object.entries(JOB_STATES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
    </div>
    {loading && !data ? <Loading what="jobs" /> : null}
    {error ? <Failure text={error} /> : null}
    {data && !data.rows.length ? <Empty>No completed job matches.</Empty> : null}
    {data?.rows.length ? <RegisterTools><div className="overflow-x-auto"><table className="w-full min-w-[760px] text-sm">
      <thead><tr className="text-left text-xs text-neutral-500">{head("job_number")}{head("completed_on")}<th>Order · customer</th><th>Profile · die · press</th>{head("good_kg", true)}{head("cost_per_kg", true)}{head("margin", true)}<th>State</th></tr></thead>
      <tbody>{data.rows.map(r => <tr key={r.job_id} className="border-t border-neutral-100 align-top">
        <td className="py-2"><Link href={`/insights/costing/jobs/${r.job_id}`} className="font-bold underline">{r.job_number}</Link></td><td>{r.completed_on}</td>
        <td className="min-w-0">{r.order_number ?? "—"}<span className="block text-xs text-neutral-500">{r.customer_name ?? ""}</span></td>
        <td>{r.profile_code ?? "—"}<span className="block text-xs text-neutral-500">{[r.die_number, r.machine_name].filter(Boolean).join(" · ")}</span></td>
        <td className="text-right tabular-nums">{kg(r.good_kg)}</td><td className="text-right tabular-nums">{r.complete ? perKgText(r.cost_per_kg) : "—"}</td>
        <td className={`text-right tabular-nums ${r.margin !== null && r.margin < 0 ? "font-bold text-rose-700" : ""}`}>{r.margin === null ? "—" : inr(r.margin)}</td>
        <td>{r.complete ? <Pill value="approved" label="costed" /> : <Pill value="held" label={`${r.missing.length} missing`} />}</td>
      </tr>)}</tbody></table></div></RegisterTools> : null}
    {data ? <Pager page={page} total={data.total_count} onPage={setPage} /> : null}
  </Section>;
}

type Line = { key: string; label: string; amount: number | null; basis: string | null; per_kg: number | null; estimate_per_kg: number | null; variance_per_kg: number | null };
type Job = JobRow & { lines: Line[]; input_kg: number | null; input_basis: string | null; output_kg: number; rejected_kg: number; process_scrap_kg: number; recoverable_scrap_kg: number; press_hours: number | null;
  pushes: number; recovery_percent: number | null; kg_per_press_hour: number | null; estimate: Record<string, number | string> | null; revenue_basis: string; customer_id: string | null;
  energy: { day: string; source: string; basis: string; share: number | null; kwh: number; cost: number | null }[] };

export function CostJobDetail({ id }: { id: string }) {
  const { data, error, loading } = useCostRead<Job>("fs_costing", "job", { job_id: id }, [id]);
  if (loading && !data) return <Loading what="the job's cost" />;
  if (error) return <Failure text={error} />;
  if (!data) return null;
  const hasEstimate = !!data.estimate;
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Tile label="Actual cost" value={data.complete ? inr(data.total_cost) : "Incomplete"} sub={data.complete ? `${perKgText(data.cost_per_kg)} of good output` : "Lines below say what is missing"} tone={data.complete ? undefined : "warn"} />
      <Tile label="Revenue (share of order)" value={inr(data.revenue)} sub={data.revenue_basis} />
      <Tile label="Margin" value={data.margin === null ? "—" : inr(data.margin)} sub={data.margin === null ? "Needs a complete cost and an invoice" : pct(marginPercent(data.revenue, data.total_cost))} tone={data.margin !== null && data.margin < 0 ? "bad" : undefined} />
      <Tile label="Recovery" value={pct(data.recovery_percent)} sub={`${kg(data.good_kg)} good from ${kg(data.input_kg)} billet (${data.input_basis ?? "no input"})${hasEstimate ? ` · quoted ${pct(data.estimate?.recovery_percent)}` : ""}`} />
    </div>
    <Missing items={data.missing} pending={data.pending} />
    <Section title="Cost lines" description={hasEstimate ? "Actual per good kg against the accepted quotation line." : "This order has no accepted quotation line, so there is no estimate to compare."}>
      <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm">
        <thead><tr className="text-left text-xs uppercase text-neutral-500"><th className="py-2">Line</th><th className="text-right">Amount</th><th className="text-right">Per kg</th>{hasEstimate ? <><th className="text-right">Quoted per kg</th><th className="text-right">Difference</th></> : null}<th className="pl-4">Basis</th></tr></thead>
        <tbody>{data.lines.map(l => <tr key={l.key} className="border-t border-neutral-100 align-top"><td className="py-2 font-semibold">{l.label}</td>
          <td className="text-right tabular-nums">{l.amount === null ? <span className="text-amber-800">Not captured</span> : inr(l.amount)}</td><td className="text-right tabular-nums">{l.per_kg === null ? "—" : inr(l.per_kg)}</td>
          {hasEstimate ? <><td className="text-right tabular-nums">{l.estimate_per_kg === null ? "—" : inr(l.estimate_per_kg)}</td>
            <td className={`text-right tabular-nums ${l.variance_per_kg !== null && l.variance_per_kg > 0 ? "text-rose-700" : "text-emerald-700"}`}>{l.variance_per_kg === null ? "—" : `${l.variance_per_kg > 0 ? "+" : ""}${inr(l.variance_per_kg)}`}</td></> : null}
          <td className="pl-4 text-xs text-neutral-600">{l.basis ?? "—"}</td></tr>)}
          <tr className="border-t-2 border-neutral-300 font-black"><td className="py-2">Total</td><td className="text-right tabular-nums">{inr(data.total_cost)}</td><td className="text-right tabular-nums">{inr(data.cost_per_kg)}</td>{hasEstimate ? <><td /><td /></> : null}<td /></tr>
        </tbody></table></div>
    </Section>
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="Production record">
        <dl className="grid grid-cols-2 gap-2 text-sm">
          {[["Order", data.order_id ? <Link key="o" className="font-bold underline" href={`/orders/${data.order_id}`}>{data.order_number}</Link> : "—"], ["Customer", data.customer_name ?? "—"], ["Profile", data.profile_code ?? "—"], ["Die", data.die_number ?? "—"],
            ["Press", data.machine_name ?? "—"], ["Completed", data.completed_on], ["Output", kg(data.output_kg)], ["QC rejected", kg(data.rejected_kg)], ["Process scrap", kg(data.process_scrap_kg)],
            ["Recoverable scrap", kg(data.recoverable_scrap_kg)], ["Press time", data.press_hours === null ? "No pushes recorded" : `${data.press_hours} h (${data.pushes} pushes)`], ["Good kg per press hour", data.kg_per_press_hour ?? "—"]]
            .map(([k, v]) => <div key={String(k)} className="min-w-0"><dt className="text-xs font-bold uppercase text-neutral-500">{k}</dt><dd className="break-words">{v}</dd></div>)}
        </dl>
        <Link href={`/production/${data.job_id}`} className="text-sm font-bold underline">Open the production job</Link>
      </Section>
      <Section title="Energy share" description="The job's share of each electricity reading on its press, by press time that day (FS-123).">
        {data.energy.length ? <ul className="space-y-1 text-sm">{data.energy.map((e, n) => <li key={n} className="flex justify-between gap-2 rounded-lg bg-neutral-50 px-2 py-1">
          <span>{e.day} · {e.source === "meter" ? "shift meter" : "reading"} · {e.basis.replaceAll("_", " ")}{e.share !== null ? ` · ${pct(e.share * 100)}` : ""}</span><span className="tabular-nums">{kwh(e.kwh)} · {inr(e.cost)}</span></li>)}</ul>
          : <Empty>No energy reading or shift meter covers this job&apos;s press days.</Empty>}
      </Section>
    </div>
  </div>;
}

type ProfitRow = { key: string | null; label: string | null; jobs: number; costed_jobs: number; incomplete_jobs: number; uninvoiced_jobs: number; kg: number | null; cost: number | null; revenue: number | null; margin: number | null; margin_percent: number | null; cost_per_kg: number | null };

export function ProfitByDimension() {
  const p = useMonthPeriod();
  const [dimension, setDimension] = useState<keyof typeof PROFIT_DIMENSIONS>("order"), [sort, setSort] = useState<"margin" | "margin_percent" | "revenue" | "kg">("margin"), [page, setPage] = useState(1);
  const { data, error, loading } = useCostRead<{ rows: ProfitRow[]; total_count: number; basis: string }>("fs_costing", "profit", { from: p.from, to: p.to, dimension, sort, page }, [p.from, p.to, dimension, sort, page]);
  return <Section title="Actual profit" description="Per order, customer, profile, die or press, from fully costed and invoiced jobs. Losses first." actions={<PeriodPicker {...p} />}>
    <div className="flex flex-wrap gap-1" role="tablist">{Object.entries(PROFIT_DIMENSIONS).map(([k, v]) => <button key={k} type="button" role="tab" aria-selected={dimension === k}
      onClick={() => { setDimension(k as keyof typeof PROFIT_DIMENSIONS); setPage(1); }} className={`min-h-10 rounded-xl px-3 text-sm font-bold ${dimension === k ? "bg-neutral-950 text-white" : "border border-neutral-300 bg-white"}`}>{v}</button>)}
      <label className="ml-auto text-xs font-semibold">Sort<select className={inputClass} value={sort} onChange={e => setSort(e.target.value as typeof sort)}><option value="margin">Margin (losses first)</option><option value="margin_percent">Margin %</option><option value="revenue">Revenue</option><option value="kg">Kg</option></select></label></div>
    {loading && !data ? <Loading what="profit" /> : null}
    {error ? <Failure text={error} /> : null}
    {data && !data.rows.length ? <Empty>No completed job in the period.</Empty> : null}
    {data?.rows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-sm">
      <thead><tr className="text-left text-xs uppercase text-neutral-500"><th className="py-2">{PROFIT_DIMENSIONS[dimension]}</th><th className="text-right">Kg</th><th className="text-right">Revenue</th><th className="text-right">Cost</th><th className="text-right">Cost/kg</th><th className="text-right">Margin</th><th className="text-right">Margin %</th><th>Not counted</th></tr></thead>
      <tbody>{data.rows.map(r => <tr key={r.key ?? "none"} className="border-t border-neutral-100"><td className="py-2 font-semibold">{r.label ?? "Not recorded"}</td>
        <td className="text-right tabular-nums">{kg(r.kg)}</td><td className="text-right tabular-nums">{inr(r.revenue)}</td><td className="text-right tabular-nums">{inr(r.cost)}</td><td className="text-right tabular-nums">{inr(r.cost_per_kg)}</td>
        <td className={`text-right font-bold tabular-nums ${r.margin !== null && r.margin < 0 ? "text-rose-700" : ""}`}>{inr(r.margin)}</td><td className="text-right tabular-nums">{pct(r.margin_percent)}</td>
        <td className="text-xs text-neutral-600">{[r.incomplete_jobs ? `${r.incomplete_jobs} incomplete` : "", r.uninvoiced_jobs ? `${r.uninvoiced_jobs} not invoiced` : ""].filter(Boolean).join(", ") || "—"}</td></tr>)}</tbody></table></div> : null}
    {data ? <><Pager page={page} total={data.total_count} onPage={setPage} /><p className="text-xs text-neutral-500">{data.basis}</p></> : null}
  </Section>;
}

type VarianceRow = { job_id: string; job_number: string; completed_on: string; profile_code: string | null; die_number: string | null; machine_name: string | null; good_kg: number; recovery_actual: number | null; recovery_estimate: number | null;
  scrap_actual: number | null; scrap_estimate: number | null; kg_per_hour: number | null; kg_per_hour_profile_median: number | null; cost_per_kg: number | null; estimate_cost_per_kg: number | null; complete: boolean };
type Suggestion = { profile_id: string; profile_code: string; profile_name: string; current_percent: number | null; runs: number; median_percent: number; mean_percent: number; low_percent: number; high_percent: number; suggested_percent: number };

const diff = (a: number | null, b: number | null, unit = "") => { const d = difference(a, b); return d === null ? "—" : `${d > 0 ? "+" : ""}${d.toLocaleString("en-IN")}${unit}`; };
const kwh = (v: number | null | undefined) => `${Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })} kWh`;

export function VarianceReport({ canDecide }: { canDecide: boolean }) {
  const p = useMonthPeriod();
  const [page, setPage] = useState(1), [message, setMessage] = useState<Note>(null), [busy, setBusy] = useState<string | null>(null);
  const { data, error, loading, reload } = useCostRead<{ rows: VarianceRow[]; total_count: number; suggestions: Suggestion[]; basis: string }>("fs_costing", "variance", { from: p.from, to: p.to, page }, [p.from, p.to, page]);
  async function decide(s: Suggestion, decision: "apply" | "dismiss") {
    setBusy(s.profile_id);
    const ok = await costWrite("fs_costing", "decide_suggestion", { profile_id: s.profile_id, decision }, setMessage,
      decision === "apply" ? `${s.profile_code}: standard recovery set to ${s.suggested_percent}%.` : `${s.profile_code}: suggestion dismissed until ten more runs.`);
    setBusy(null); if (ok) void reload();
  }
  return <div className="space-y-4">
    <Section title="Standard recovery to review" description="Profiles with ten measured runs since the last decision whose median recovery differs from the standard by half a point or more.">
      <Message value={message} />
      {data?.suggestions.length ? <ul className="grid gap-3 lg:grid-cols-2">{data.suggestions.map(s => <li key={s.profile_id} className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm">
        <p className="font-black">{s.profile_code} <span className="font-normal text-neutral-600">{s.profile_name}</span></p>
        <p className="mt-1">Standard {s.current_percent === null ? "not set" : pct(s.current_percent)} · last {s.runs} runs: median <b>{pct(s.median_percent)}</b> (mean {pct(s.mean_percent)}, {pct(s.low_percent)} – {pct(s.high_percent)})</p>
        {canDecide ? <div className="mt-2 flex flex-wrap gap-2"><button type="button" className={buttonClass} disabled={busy === s.profile_id} onClick={() => decide(s, "apply")}>Set standard to {s.suggested_percent}%</button>
          <button type="button" className={secondaryClass} disabled={busy === s.profile_id} onClick={() => decide(s, "dismiss")}>Keep current</button></div> : <p className="mt-2 text-xs text-neutral-600">The owner or admin decides.</p>}
      </li>)}</ul> : data ? <Empty>No profile has ten new measured runs away from its standard.</Empty> : null}
    </Section>
    <Section title="Estimate against actual" description="Each completed job against its accepted quotation line, and its press rate against the profile's previous ten runs." actions={<PeriodPicker {...p} />}>
      {loading && !data ? <Loading what="the variance report" /> : null}
      {error ? <Failure text={error} /> : null}
      {data && !data.rows.length ? <Empty>No completed job in the period.</Empty> : null}
      {data?.rows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[820px] text-sm">
        <thead><tr className="text-left text-xs uppercase text-neutral-500"><th className="py-2">Job</th><th>Profile · press</th><th className="text-right">Recovery act / quoted</th><th className="text-right">Scrap act / allowed</th><th className="text-right">Kg/h vs median</th><th className="text-right">Cost/kg act / quoted</th></tr></thead>
        <tbody>{data.rows.map(r => <tr key={r.job_id} className="border-t border-neutral-100"><td className="py-2"><Link href={`/insights/costing/jobs/${r.job_id}`} className="font-bold underline">{r.job_number}</Link><span className="block text-xs text-neutral-500">{r.completed_on}</span></td>
          <td>{r.profile_code ?? "—"}<span className="block text-xs text-neutral-500">{r.machine_name ?? ""}</span></td>
          <td className="text-right tabular-nums">{pct(r.recovery_actual)} / {pct(r.recovery_estimate)}<span className="block text-xs">{diff(r.recovery_actual, r.recovery_estimate, " pts")}</span></td>
          <td className="text-right tabular-nums">{pct(r.scrap_actual)} / {pct(r.scrap_estimate)}<span className="block text-xs">{diff(r.scrap_actual, r.scrap_estimate, " pts")}</span></td>
          <td className="text-right tabular-nums">{r.kg_per_hour ?? "—"} / {r.kg_per_hour_profile_median ?? "—"}</td>
          <td className="text-right tabular-nums">{r.complete ? inr(r.cost_per_kg) : "incomplete"} / {inr(r.estimate_cost_per_kg)}<span className="block text-xs">{r.complete ? diff(r.cost_per_kg, r.estimate_cost_per_kg) : ""}</span></td></tr>)}</tbody></table></div> : null}
      {data ? <><Pager page={page} total={data.total_count} onPage={setPage} /><p className="text-xs text-neutral-500">{data.basis}</p></> : null}
    </Section>
  </div>;
}

type Rates = { today: string; presses: { machine_id: string; machine_name: string; rate: number | null }[]; electricity_kwh: number | null; electricity_source_rate: number | null; scrap_credit_kg: number | null;
  approved_costing_rates: Record<string, number> | null; history: { id: string; kind: string; machine_name: string | null; rate: number; effective_from: string; effective_to: string | null; note: string | null; created_by: string | null }[] };

export function CostRates() {
  const { data, error, loading, reload } = useCostRead<Rates>("fs_costing", "rates", {});
  const [kind, setKind] = useState<keyof typeof RATE_KINDS>("press_hour"), [machine, setMachine] = useState(""), [rate, setRate] = useState(""), [from, setFrom] = useState(businessToday()), [note, setNote] = useState("");
  const [message, setMessage] = useState<Note>(null), [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const ok = await costWrite("fs_costing", "set_rate", { kind, machine_id: kind === "press_hour" ? machine : undefined, rate: Number(rate), effective_from: from, note: note.trim() || undefined }, setMessage, "Rate saved. Jobs completed from that date use it.");
    setBusy(false); if (ok) { setRate(""); setNote(""); void reload(); }
  }
  if (loading && !data) return <Loading what="rates" />;
  if (error) return <Failure text={error} />;
  if (!data) return null;
  return <div className="grid gap-4 lg:grid-cols-2">
    <Section title="Rates in force today" description="Billet, conversion and finishing standards come from the approved costing rates; these three are the costing spine's own.">
      <ul className="space-y-2 text-sm">{data.presses.map(p => <li key={p.machine_id} className="flex flex-wrap justify-between gap-x-2 rounded-xl bg-neutral-50 px-3 py-2"><span className="font-semibold">{p.machine_name}</span>
        <span className="tabular-nums">{p.rate === null ? <span className="text-amber-800">No press rate: standard conversion per kg is used</span> : `${inr(p.rate)}/h`}</span></li>)}
        <li className="flex justify-between gap-2 rounded-xl bg-neutral-50 px-3 py-2"><span className="font-semibold">Electricity for shift meters</span><span className="tabular-nums">{data.electricity_kwh !== null ? `${inr(data.electricity_kwh)}/kWh` : data.electricity_source_rate !== null ? `${inr(data.electricity_source_rate)}/kWh (energy source default)` : "Not set"}</span></li>
        <li className="flex justify-between gap-2 rounded-xl bg-neutral-50 px-3 py-2"><span className="font-semibold">Recoverable scrap credit</span><span className="tabular-nums">{data.scrap_credit_kg === null ? "Not set (no credit taken)" : `${inr(data.scrap_credit_kg)}/kg`}</span></li>
      </ul>
      <p className="text-xs text-neutral-600">Approved standards today: {Object.entries(data.approved_costing_rates ?? {}).map(([k, n]) => `${n} ${k}`).join(", ") || "none"}.</p>
    </Section>
    <Section title="Set a rate" description="A new rate starts on its date and ends the previous one the day before. Earlier jobs keep the rate they were costed with.">
      <Message value={message} />
      <label className="block text-xs font-semibold">Rate<select className={inputClass} value={kind} onChange={e => setKind(e.target.value as keyof typeof RATE_KINDS)}>{Object.entries(RATE_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      {kind === "press_hour" ? <label className="block text-xs font-semibold">Press<select className={inputClass} value={machine} onChange={e => setMachine(e.target.value)}><option value="">Choose a press</option>{data.presses.map(p => <option key={p.machine_id} value={p.machine_id}>{p.machine_name}</option>)}</select></label> : null}
      <div className="grid grid-cols-2 gap-2"><label className="text-xs font-semibold">Amount (INR)<input className={inputClass} inputMode="decimal" value={rate} onChange={e => setRate(e.target.value)} /></label>
        <label className="text-xs font-semibold">From<input type="date" className={inputClass} value={from} max={data.today} onChange={e => setFrom(e.target.value)} /></label></div>
      <label className="block text-xs font-semibold">Note (optional)<input className={inputClass} value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. FY 2026-27 labour and overhead" /></label>
      <button type="button" className={buttonClass} disabled={busy || !rate || (kind === "press_hour" && !machine)} onClick={save}>Save rate</button>
      {data.history.length ? <ul className="space-y-1 border-t border-neutral-100 pt-2 text-xs text-neutral-700">{data.history.slice(0, 8).map(h => <li key={h.id}>{RATE_KINDS[h.kind as keyof typeof RATE_KINDS] ?? h.kind}{h.machine_name ? ` · ${h.machine_name}` : ""}: {inr(h.rate)} from {h.effective_from}{h.effective_to ? ` to ${h.effective_to}` : ""} · {h.created_by ?? ""}</li>)}</ul> : null}
    </Section>
  </div>;
}

type EnergyData = { month: string; readings: { reading_id: string; reading_date: string; machine_text: string | null; machine_name: string | null; kwh: number; cost: number | null; entered_production_kg: number | null; entered_cost_per_kg: number | null;
  production_kg: number | null; cost_per_kg: number | null; jobs: { job_id: string; job_number: string; basis: string; share: number | null; kwh: number; cost: number | null }[]; unallocated: string | null }[];
  presses: { machine_name: string; reading_kwh: number | null; allocated_cost: number | null; meter_kwh: number | null; meter_cost: number | null; production_kg: number | null; cost_per_kg: number | null }[]; unmatched_readings: number; basis: string };

export function EnergyAllocation() {
  const [month, setMonth] = useState(businessToday().slice(0, 7));
  const { data, error, loading } = useCostRead<EnergyData>("fs_costing", "energy", { month }, [month]);
  return <div className="space-y-4">
    <Section title="Energy into job cost" description="Each electricity reading's production kg is worked out from completed jobs, and its cost is shared between the jobs pressed that day."
      actions={<label className="text-xs font-semibold">Month<input type="month" className={inputClass} value={month} max={businessToday().slice(0, 7)} onChange={e => e.target.value && setMonth(e.target.value)} /></label>}>
      {loading && !data ? <Loading what="energy readings" /> : null}
      {error ? <Failure text={error} /> : null}
      {data?.presses.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{data.presses.map(p => <Tile key={p.machine_name} label={p.machine_name} value={p.cost_per_kg === null ? "—" : `${inr(p.cost_per_kg)}/kg`}
        sub={`${kg(p.production_kg)} completed · ${inr(p.allocated_cost)} from readings${p.meter_kwh ? ` · ${kwh(p.meter_kwh)} from shift meters` : ""}`} />)}</div> : null}
      {data?.unmatched_readings ? <Failure text={`${data.unmatched_readings} reading(s) name no known press, so they are not in any job's cost. Correct the press on the energy reading.`} /> : null}
      {data && !data.readings.length ? <Empty>No electricity reading in this month.</Empty> : null}
      {data?.readings.length ? <ul className="space-y-2">{data.readings.map(r => <li key={r.reading_id} className="rounded-xl border border-neutral-200 p-3 text-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-2"><p className="font-black">{r.reading_date} · {r.machine_name ?? <span className="text-amber-800">“{r.machine_text || "no press"}” not matched</span>}</p>
          <p className="tabular-nums">{kwh(r.kwh)} · {inr(r.cost)}</p></div>
        <p className="mt-1 text-neutral-700">Production from jobs <b>{kg(r.production_kg)}</b> → <b>{r.cost_per_kg === null ? "—" : `${inr(r.cost_per_kg)}/kg`}</b>
          <span className="text-neutral-500"> (entered: {kg(r.entered_production_kg)}, {r.entered_cost_per_kg === null ? "—" : `${inr(r.entered_cost_per_kg)}/kg`})</span></p>
        {r.jobs.length ? <ul className="mt-2 flex flex-wrap gap-2">{r.jobs.map(j => <li key={j.job_id}><Link href={`/insights/costing/jobs/${j.job_id}`} className="inline-flex rounded-lg bg-neutral-100 px-2 py-1 text-xs font-semibold hover:bg-neutral-200">
          {j.job_number}: {inr(j.cost)} ({j.share === null ? "" : pct(j.share * 100) + " by "}{j.basis.replaceAll("_", " ")})</Link></li>)}</ul>
          : <p className="mt-1 text-xs text-amber-800">Not allocated: {(r.unallocated ?? "").replaceAll("_", " ")}</p>}
      </li>)}</ul> : null}
      {data ? <p className="text-xs text-neutral-500">{data.basis}</p> : null}
    </Section>
  </div>;
}
