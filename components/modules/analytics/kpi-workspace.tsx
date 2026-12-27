"use client";

import { barPercent } from "@/lib/calculations/share";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { getKpiWorkspaceAction } from "@/lib/actions/kpi-workspace";
import {
  allowedKpis, DASHBOARD_PRESETS, formatKpiValue, kpiCsv, kpiPreferenceKey, kpiRequestSchema,
  metricChange, personalDashboardSchema, readPersonalDashboards, reportingPeriod, targetStatus, writePersonalDashboards,
  type KpiDefinition, type KpiId, type KpiMetric, type KpiSnapshot, type PersonalDashboard, type PersonalTarget,
} from "@/lib/analytics/kpi-workspace";
import { getWorkspaceStorage } from "@/lib/preferences/workspace-preferences";
import type { UserRole } from "@/types/app";

type Props = {
  companyId: string; userId: string; role: UserRole; today: string; initialPeriod: { from: string; through: string };
  initialSnapshot: KpiSnapshot | null; initialError: string | null; drilldowns: Partial<Record<KpiId, string>>;
};
const flagLabels = { met: "Personal target met", attention: "Needs attention", incomplete: "Evidence incomplete", no_target: "No personal target" };
const flagClasses = { met: "border-emerald-200 bg-emerald-50 text-emerald-800", attention: "border-amber-200 bg-amber-50 text-amber-900", incomplete: "border-slate-200 bg-slate-50 text-slate-600", no_target: "border-neutral-200 bg-neutral-50 text-neutral-500" };
const rolePreset = (role: UserRole) => role === "accounts" ? "cash" : ["production_manager", "factory_manager"].includes(role) ? "production" : role === "dispatch_manager" ? "dispatch" : ["quality", "inventory_manager"].includes(role) ? "quality_stock" : role === "sales_manager" ? "sales" : "overview";

function KpiCard({ definition, metric, target, href }: { definition: KpiDefinition; metric: KpiMetric; target?: PersonalTarget; href?: string }) {
  const state = targetStatus(metric, target), change = metricChange(definition, metric);
  return <Card className="min-w-0" data-kpi={definition.id}>
    <CardContent className="flex h-full min-w-0 flex-col gap-3">
      <div className="flex items-start justify-between gap-2"><h2 className="text-sm font-bold text-neutral-700">{definition.label}</h2><span className="shrink-0 rounded-md bg-neutral-100 px-1.5 py-1 text-[10px] font-bold uppercase tracking-wider text-neutral-500">{definition.scope === "current" ? "Live" : "Period"}</span></div>
      <p className="break-words text-2xl font-black tracking-tight text-neutral-950 sm:text-3xl">{formatKpiValue(metric.value, definition.unit)}</p>
      {change ? <p className={`text-xs font-semibold ${change.favourable === true ? "text-emerald-700" : change.favourable === false ? "text-amber-800" : "text-neutral-500"}`}>
        {change.delta > 0 ? "+" : ""}{new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(change.delta)} {change.kind === "points" ? "percentage points" : definition.unit === "count" ? "records" : definition.unit} versus previous period
      </p> : <p className="text-xs text-neutral-500">{definition.scope === "current" ? "Current state; no historical balance comparison" : "Comparable previous result not captured"}</p>}
      <span className={`w-fit rounded-lg border px-2 py-1 text-xs font-semibold ${flagClasses[state]}`}>{flagLabels[state]}</span>
      {target ? <p className="text-xs text-neutral-600">Personal target: {target.direction === "at_least" ? "at least" : "at most"} {formatKpiValue(target.value, definition.unit)}.</p> : null}
      {metric.missing > 0 ? <p className="text-xs font-semibold text-amber-800">{metric.missing} source records need complete observations.</p> : null}
      <details className="text-xs leading-5 text-neutral-600"><summary className="cursor-pointer font-semibold text-neutral-700">Definition and evidence</summary><p className="mt-2">{definition.definition}</p>
        {metric.denominator !== null ? <p className="mt-2">Numerator: {formatKpiValue(metric.numerator, definition.id === "plan_attainment" ? "kg" : "count")}. Denominator: {formatKpiValue(metric.denominator, definition.id === "plan_attainment" ? "kg" : "count")}{definition.id === "plan_attainment" ? "" : " decisions"}. {metric.denominator === 0 ? "There is no eligible denominator for this rate." : ""}</p> : null}
      </details>
      <div className="mt-auto border-t border-neutral-100 pt-3">{href ? <Link href={href} className="text-xs font-bold text-teal-800 underline decoration-teal-200 underline-offset-4">{definition.action}</Link> : <p className="text-xs text-neutral-500">Ask the responsible team to review the source records.</p>}</div>
    </CardContent>
  </Card>;
}

function TrendChart({ snapshot, definitions }: { snapshot: KpiSnapshot; definitions: readonly KpiDefinition[] }) {
  const choices = definitions.filter(kpi => kpi.trend);
  const [metricId, setMetricId] = useState<KpiId>(choices[0]?.id ?? "completed_kg");
  const [selectedDay, setSelectedDay] = useState(snapshot.through);
  const definition = choices.find(kpi => kpi.id === metricId) ?? choices[0];
  if (!definition) return null;
  const points = snapshot.series.map(point => ({ date: point.date, value: point.values[definition.id] ?? null }));
  const known = points.flatMap(point => point.value === null ? [] : [point.value]);
  const high = Math.max(1, ...known), low = Math.min(0, ...known), span = high - low;
  const y = (value: number) => 18 + (high - value) / span * 164, zero = y(0);
  const active = points.find(point => point.date === selectedDay) ?? points.at(-1);
  const width = 680 / Math.max(1, points.length);
  return <Card className="min-w-0"><CardContent className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-[10px] font-bold uppercase tracking-[0.2em] text-teal-700">Activity trend</p><h2 className="mt-1 text-lg font-bold text-neutral-950">Daily recorded activity</h2></div>
      <label className="min-w-0 text-xs font-semibold text-neutral-600">Trend metric<select aria-label="Trend metric" className="form-input mt-1 max-w-full" value={definition.id} onChange={event => setMetricId(event.target.value as KpiId)}>{choices.map(kpi => <option key={kpi.id} value={kpi.id}>{kpi.label}</option>)}</select></label></div>
    <p className="text-xs text-neutral-500">{definition.label} / {definition.unit}. {snapshot.from} to {snapshot.through}. Gaps mean observations were not captured.</p>
    <svg viewBox="0 0 720 212" className="block w-full" role="img" aria-label={`${definition.label} daily trend in ${definition.unit} from ${snapshot.from} to ${snapshot.through}`}>
      <line x1="20" x2="700" y1={zero} y2={zero} stroke="#a3a3a3" strokeWidth="1" />
      {points.map((point, index) => point.value === null ? <circle key={point.date} cx={20 + index * width + width / 2} cy={198} r="2" fill="#a3a3a3"><title>{point.date}: not captured</title></circle> :
        <rect key={point.date} x={20 + index * width + Math.min(2, width / 5)} y={Math.min(zero, y(point.value))} width={Math.max(1, width - Math.min(4, width / 3))} height={Math.max(1, Math.abs(zero - y(point.value)))} rx="2" fill={point.date === active?.date ? "#0f766e" : point.value < 0 ? "#b45309" : "#99d5ce"} onMouseEnter={() => setSelectedDay(point.date)}>
          <title>{point.date}: {formatKpiValue(point.value, definition.unit)}</title>
        </rect>)}
      <text x="20" y="210" fontSize="10" fill="#737373">{snapshot.from}</text><text x="700" y="210" textAnchor="end" fontSize="10" fill="#737373">{snapshot.through}</text>
    </svg>
    <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl bg-neutral-50 p-3"><label className="text-xs font-semibold text-neutral-600">Inspect day<select aria-label="Inspect trend day" className="form-input mt-1" value={active?.date ?? ""} onChange={event => setSelectedDay(event.target.value)}>{points.map(point => <option key={point.date} value={point.date}>{point.date}</option>)}</select></label><p className="text-lg font-bold text-neutral-900">{formatKpiValue(active?.value ?? null, definition.unit)}</p></div>
    <details className="text-xs text-neutral-600"><summary className="cursor-pointer font-semibold">View daily values</summary><div className="mt-3 max-h-60 overflow-auto rounded-lg border border-neutral-200"><table className="w-full text-left text-xs"><thead><tr><th className="p-2">Date</th><th className="p-2">{definition.label}</th></tr></thead><tbody>{points.map(point => <tr key={point.date} className="border-t border-neutral-100"><td className="p-2">{point.date}</td><td className="p-2">{formatKpiValue(point.value, definition.unit)}</td></tr>)}</tbody></table></div></details>
  </CardContent></Card>;
}

export function KpiWorkspace(props: Props) {
  const catalogue = allowedKpis(props.role), ids = new Set(catalogue.map(kpi => kpi.id));
  const presets = DASHBOARD_PRESETS.map(preset => ({ ...preset, widgets: preset.widgets.filter(id => ids.has(id)) })).filter(preset => preset.widgets.length);
  const initial = presets.find(preset => preset.id === rolePreset(props.role)) ?? presets[0];
  const [viewId, setViewId] = useState(initial.id), [widgets, setWidgets] = useState<KpiId[]>(initial.widgets);
  const [targets, setTargets] = useState<Partial<Record<KpiId, PersonalTarget>>>({});
  const [saved, setSaved] = useState<PersonalDashboard[]>([]), [name, setName] = useState(initial.name);
  const [configuring, setConfiguring] = useState(false), [search, setSearch] = useState("");
  const [period, setPeriod] = useState(props.initialPeriod), [snapshot, setSnapshot] = useState(props.initialSnapshot);
  const [message, setMessage] = useState(""), [error, setError] = useState(props.initialError), [pending, setPending] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const requestVersion = useRef(0), mounted = useRef(true);
  const preferenceKey = kpiPreferenceKey(props.companyId, props.userId);
  useEffect(() => {
    mounted.current = true;
    const load = () => setSaved(readPersonalDashboards(getWorkspaceStorage(), preferenceKey, props.role));
    load();
    const onStorage = (event: StorageEvent) => { if (event.key === preferenceKey) load(); };
    window.addEventListener("storage", onStorage);
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => { mounted.current = false; requestVersion.current++; window.removeEventListener("storage", onStorage); window.clearInterval(timer); };
  }, [preferenceKey, props.role]);

  function chooseView(id: string) {
    const view = presets.find(preset => preset.id === id) ?? saved.find(dashboard => dashboard.id === id);
    if (!view) return;
    setViewId(id); setName(view.name); setWidgets(view.widgets); setTargets("targets" in view ? view.targets : {}); setMessage("");
  }
  function moveWidget(index: number, offset: number) {
    const next = [...widgets], other = index + offset;
    if (other < 0 || other >= next.length) return;
    [next[index], next[other]] = [next[other], next[index]]; setWidgets(next);
  }
  function saveView(asNew = false) {
    const existing = asNew ? undefined : saved.find(view => view.id === viewId);
    const result = personalDashboardSchema.safeParse({ id: existing?.id ?? crypto.randomUUID(), name, widgets, targets });
    if (!result.success) { setMessage("Choose one to twelve KPIs and a dashboard name of up to 60 characters."); return; }
    const latest = readPersonalDashboards(getWorkspaceStorage(), preferenceKey, props.role);
    const next = [result.data, ...latest.filter(view => view.id !== result.data.id)];
    if (next.length > 8) { setMessage("Eight saved dashboards are available. Update or remove an existing view first."); return; }
    setSaved(next); setViewId(result.data.id);
    setMessage(writePersonalDashboards(getWorkspaceStorage(), preferenceKey, next) ? "Dashboard saved for your account and company in this browser." : "This browser could not save preferences. The current dashboard remains usable until you leave.");
  }
  function deleteView() {
    const next = readPersonalDashboards(getWorkspaceStorage(), preferenceKey, props.role).filter(view => view.id !== viewId);
    setSaved(next); chooseView(initial.id);
    setMessage(writePersonalDashboards(getWorkspaceStorage(), preferenceKey, next) ? "Saved dashboard removed." : "This browser could not update saved preferences.");
  }
  async function load(exportCsv = false) {
    const parsed = kpiRequestSchema.safeParse(period);
    if (!parsed.success) { setError("Choose a valid reporting period of one to 92 days."); return; }
    const version = ++requestVersion.current;
    setPending(true); setError(null); setSnapshot(null);
    try {
      const result = await getKpiWorkspaceAction(parsed.data);
      if (!mounted.current || version !== requestVersion.current) return;
      if (!result.success) { setError(result.error); return; }
      setSnapshot(result.data); setNow(Date.now());
      if (exportCsv) {
        const url = URL.createObjectURL(new Blob(["\uFEFF", kpiCsv(result.data, widgets, name)], { type: "text/csv;charset=utf-8" }));
        const anchor = document.createElement("a"); anchor.href = url; anchor.download = `extrusionos-kpis-${result.data.from}-${result.data.through}.csv`;
        anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch { if (mounted.current && version === requestVersion.current) setError("The KPI request could not be confirmed. Refresh to try again."); }
    finally { if (mounted.current && version === requestVersion.current) setPending(false); }
  }
  const fresh = snapshot && now - Date.parse(snapshot.generatedAt) <= 900_000 && now - Date.parse(snapshot.generatedAt) >= -60_000;
  const data = fresh ? snapshot : null;
  const definitions = widgets.flatMap(id => catalogue.find(kpi => kpi.id === id) ?? []);
  const attention = data ? definitions.filter(kpi => data.metrics[kpi.id] && targetStatus(data.metrics[kpi.id]!, targets[kpi.id]) === "attention") : [];
  const issues: { id: KpiId; text: string }[] = data ? [
    { id: "delayed_orders" as const, text: "orders are past their promised dispatch date" },
    { id: "held_jobs" as const, text: "production jobs need their hold conditions resolved" },
    { id: "shipment_evidence_gaps" as const, text: "activated shipments have incomplete movement evidence; shipment totals exclude unresolved evidence" },
    { id: "unbilled_dispatches" as const, text: "dispatches need invoice-eligibility review" },
    { id: "overdue_invoices" as const, text: "overdue invoices need collection follow-up" },
    { id: "out_of_stock" as const, text: "inventory items have no available recorded stock" },
    { id: "open_meter_runs" as const, text: "meter runs remain unclosed; machine totals cover closed observations only" },
  ].filter(issue => (data.metrics[issue.id]?.value ?? 0) > 0) : [];

  return <div className="min-w-0 space-y-6">
    <PageHeader title="KPI dashboards" description="See what changed, investigate the cause and open the work that needs attention."
      actions={<Button type="button" variant="secondary" onClick={() => setConfiguring(value => !value)}>{configuring ? "Close customisation" : "Customise dashboard"}</Button>} />
    <section className="relative overflow-hidden rounded-3xl border border-teal-900/10 bg-gradient-to-br from-teal-950 via-teal-900 to-slate-900 p-5 text-white sm:p-7">
      <div className="relative max-w-3xl"><p className="text-[10px] font-bold uppercase tracking-[0.24em] text-teal-200">Operational intelligence</p><h2 className="mt-2 text-2xl font-bold tracking-tight">{name}</h2><p className="mt-2 text-sm leading-6 text-teal-100">{presets.find(preset => preset.id === viewId)?.description ?? "Your selected KPIs, in the order you need them, with personal review targets."}</p></div>
      <div className="relative mt-5 flex flex-wrap gap-2" aria-label="Dashboard presets">{presets.map(preset => <button type="button" key={preset.id} aria-pressed={viewId === preset.id} onClick={() => chooseView(preset.id)} className={`rounded-xl border px-3 py-2 text-xs font-semibold ${viewId === preset.id ? "border-white bg-white text-teal-950" : "border-white/20 bg-white/5 text-teal-50 hover:bg-white/15"}`}>{preset.name}</button>)}</div>
      {saved.length ? <label className="mt-4 block max-w-sm text-xs font-semibold text-teal-100">Saved personal dashboards<select aria-label="Saved personal dashboards" value={saved.some(view => view.id === viewId) ? viewId : ""} onChange={event => chooseView(event.target.value)} className="form-input mt-1 text-neutral-950"><option value="">Choose a saved view</option>{saved.map(view => <option key={view.id} value={view.id}>{view.name}</option>)}</select></label> : null}
    </section>

    {configuring ? <Card><CardContent className="space-y-5">
      <div><h2 className="text-lg font-bold">Build your dashboard</h2><p className="mt-1 text-xs leading-5 text-neutral-500">Choose up to twelve KPIs. Targets are personal review thresholds; they do not change company policy. Saved layouts and targets stay in this browser, scoped to your company and account. Live business values are not saved.</p></div>
      <label className="block max-w-md text-sm font-semibold">Dashboard name<input aria-label="Dashboard name" className="form-input mt-1" maxLength={60} value={name} onChange={event => setName(event.target.value)} /></label>
      <div className="grid min-w-0 gap-5 xl:grid-cols-2">
        <div className="min-w-0"><label className="block text-xs font-semibold text-neutral-600">Find a KPI<input aria-label="Find a KPI" className="form-input mt-1" value={search} onChange={event => setSearch(event.target.value)} placeholder="Output, collections, waiting..." /></label><div className="mt-3 grid max-h-96 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">{catalogue.filter(kpi => `${kpi.label} ${kpi.domain}`.toLowerCase().includes(search.toLowerCase())).map(kpi => <label key={kpi.id} className="flex min-w-0 items-start gap-2 rounded-xl border border-neutral-200 p-3 text-xs font-semibold"><input type="checkbox" aria-label={`Show ${kpi.label}`} className="mt-0.5 accent-teal-800" checked={widgets.includes(kpi.id)} disabled={!widgets.includes(kpi.id) && widgets.length >= 12} onChange={event => {
          setWidgets(event.target.checked ? [...widgets, kpi.id] : widgets.filter(id => id !== kpi.id));
          if (!event.target.checked) setTargets(previous => { const next = { ...previous }; delete next[kpi.id]; return next; });
        }} /><span className="min-w-0 break-words">{kpi.label}<span className="mt-1 block text-[10px] font-normal uppercase tracking-wider text-neutral-500">{kpi.unit} / {kpi.scope === "current" ? "live balance" : "selected period"}</span></span></label>)}</div></div>
        <div className="min-w-0"><h3 className="text-sm font-bold">Card order and targets ({widgets.length}/12)</h3><ol className="mt-3 space-y-2">{definitions.map((kpi, index) => <li key={kpi.id} className="min-w-0 rounded-xl border border-neutral-200 p-3">
          <div className="flex items-center justify-between gap-2"><p className="text-xs font-bold">{index + 1}. {kpi.label}</p><div className="flex shrink-0 gap-1"><button type="button" aria-label={`Move ${kpi.label} up`} disabled={index === 0} onClick={() => moveWidget(index, -1)} className="rounded-lg border px-2 py-1 text-xs disabled:opacity-30">Up</button><button type="button" aria-label={`Move ${kpi.label} down`} disabled={index === definitions.length - 1} onClick={() => moveWidget(index, 1)} className="rounded-lg border px-2 py-1 text-xs disabled:opacity-30">Down</button></div></div>
          <div className="mt-2 grid min-w-0 grid-cols-2 gap-2"><label className="min-w-0 text-[10px] font-semibold text-neutral-500">Target direction<select aria-label={`Target direction for ${kpi.label}`} className="form-input mt-1 w-full min-w-0 text-xs" value={targets[kpi.id]?.direction ?? (kpi.better === "lower" ? "at_most" : "at_least")} onChange={event => { const target = targets[kpi.id]; setTargets({ ...targets, [kpi.id]: { value: target?.value ?? 0, direction: event.target.value as PersonalTarget["direction"] } }); }}><option value="at_least">At least</option><option value="at_most">At most</option></select></label><label className="min-w-0 text-[10px] font-semibold text-neutral-500">Personal target ({kpi.unit})<input type="number" min="0" max="1000000000000000" step="any" aria-label={`Personal target for ${kpi.label}`} placeholder="Not set" className="form-input mt-1 w-full min-w-0 text-xs" value={targets[kpi.id]?.value ?? ""} onChange={event => {
            const value = event.target.valueAsNumber;
            setTargets(previous => { const next = { ...previous }; if (!Number.isFinite(value) || value < 0 || value > 1e15) delete next[kpi.id]; else next[kpi.id] = { value, direction: next[kpi.id]?.direction ?? (kpi.better === "lower" ? "at_most" : "at_least") }; return next; });
          }} /></label></div>
        </li>)}</ol></div>
      </div>
      <div className="flex flex-wrap gap-2"><Button type="button" onClick={() => saveView()}>Save dashboard</Button>{saved.some(view => view.id === viewId) ? <><Button type="button" variant="secondary" onClick={() => saveView(true)}>Save as new dashboard</Button><Button type="button" variant="ghost" onClick={deleteView}>Remove saved dashboard</Button></> : null}</div>
    </CardContent></Card> : null}
    {message ? <p role="status" className="rounded-xl border border-neutral-200 bg-white p-3 text-sm text-neutral-700">{message}</p> : null}

    <form className="flex flex-wrap items-end gap-3 rounded-2xl border border-neutral-200 bg-white p-4" onSubmit={event => { event.preventDefault(); void load(); }}>
      <label className="min-w-0 text-xs font-semibold text-neutral-600">Reporting period<select aria-label="Reporting period" className="form-input mt-1" defaultValue="mtd" onChange={event => { if (event.target.value !== "custom") setPeriod(reportingPeriod(event.target.value as "mtd" | "7d" | "30d" | "last_month", props.today)); }}><option value="mtd">Month to date</option><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="last_month">Last calendar month</option><option value="custom">Custom dates</option></select></label>
      <label className="min-w-0 text-xs font-semibold text-neutral-600">From<input type="date" aria-label="Period from" required max={period.through} value={period.from} onChange={event => setPeriod({ ...period, from: event.target.value })} className="form-input mt-1" /></label>
      <label className="min-w-0 text-xs font-semibold text-neutral-600">Through<input type="date" aria-label="Period through" required min={period.from} max={props.today} value={period.through} onChange={event => setPeriod({ ...period, through: event.target.value })} className="form-input mt-1" /></label>
      <Button type="submit" disabled={pending}>{pending ? "Loading evidence..." : "Apply period / refresh"}</Button><Button type="button" variant="secondary" disabled={pending || !widgets.length} onClick={() => void load(true)}>Export current KPIs</Button>
    </form>
    {error || (snapshot && !fresh) ? <div role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm font-semibold text-amber-900">{error ?? "KPI evidence is older than fifteen minutes. Refresh before using these results."} Values and target conclusions are withheld until current evidence is available.</div> : null}
    {pending ? <p role="status" className="rounded-2xl border border-neutral-200 bg-white p-6 text-sm text-neutral-500">Loading authorised source totals...</p> : null}
    {data ? <>
      <div className="flex flex-wrap justify-between gap-2 text-xs leading-5 text-neutral-500"><p>Period: {data.from} to {data.through}. Previous: {data.previousFrom} to {data.previousThrough}. Dates use Asia/Kolkata.</p><p>Source queried {new Date(data.generatedAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })} IST.</p></div>
      <p className="text-xs leading-5 text-neutral-500">Live cards always show current balances. Period cards compare equal-length date windows. {data.through === data.today ? "Today is still in progress; its activity is compared with completed previous dates. " : ""}Quotation and inspection cohorts reflect their recorded current outcomes.</p>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-4">{definitions.map(definition => data.metrics[definition.id] ? <KpiCard key={definition.id} definition={definition} metric={data.metrics[definition.id]!} target={targets[definition.id]} href={props.drilldowns[definition.id]} /> : null)}</div>
      {!definitions.length ? <p className="rounded-xl border border-dashed p-5 text-sm text-neutral-500">Choose at least one KPI in dashboard customisation.</p> : null}
      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]"><TrendChart key={`${viewId}:${data.from}:${data.through}`} snapshot={data} definitions={definitions} />
        <Card className="min-w-0"><CardContent className="space-y-4"><div><p className="text-[10px] font-bold uppercase tracking-[0.2em] text-amber-700">Act on the evidence</p><h2 className="mt-1 text-lg font-bold">Attention queue</h2></div>
          {attention.map(kpi => <div key={kpi.id} className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900"><p className="font-bold">{kpi.label} is outside your personal target.</p>{props.drilldowns[kpi.id] ? <Link className="font-semibold underline" href={props.drilldowns[kpi.id]!}>{kpi.action}</Link> : <p>Ask the responsible team to review the source records.</p>}</div>)}
          {issues.map(issue => <div key={issue.id} className="rounded-xl border border-neutral-200 p-3 text-xs leading-5 text-neutral-700"><p><strong>{data.metrics[issue.id]!.value}</strong> {issue.text}.</p>{props.drilldowns[issue.id] ? <Link href={props.drilldowns[issue.id]!} className="mt-1 inline-block font-semibold text-teal-800 underline">Open responsible workspace</Link> : null}</div>)}
          {!attention.length && !issues.length ? <p className="text-sm text-neutral-500">No configured rule is flagging work in the available evidence. This does not establish that all processes are healthy.</p> : null}
        </CardContent></Card>
      </div>
      <Card><CardContent><div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-lg font-bold">Current order flow</h2><p className="mt-1 text-xs text-neutral-500">Active orders by current stage. Counts show workload, not elapsed waiting time.</p></div><Link href="/orders" className="text-xs font-semibold text-teal-800 underline">Open orders</Link></div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{data.stages.map(stage => <div key={stage.stage} className="min-w-0 rounded-xl border border-neutral-200 p-3"><div className="flex items-start justify-between gap-2"><p className="break-words text-xs font-semibold capitalize text-neutral-600">{stage.stage.replaceAll("_", " ")}</p><strong className="text-sm">{stage.count}</strong></div><div className="mt-3 h-1.5 overflow-hidden rounded-full bg-neutral-100"><div className="h-full rounded-full bg-teal-700" style={{ width: `${barPercent(stage.count, Math.max(1, ...data.stages.map(item => item.count)))}%` }} /></div></div>)}</div>
        {!data.stages.length ? <p className="mt-3 text-sm text-neutral-500">No active orders in the current source.</p> : null}
      </CardContent></Card>
    </> : null}
  </div>;
}
