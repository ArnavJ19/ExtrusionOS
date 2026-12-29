import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { kpiDictionaryValuesAction } from "@/lib/actions/kpi-dictionary";
import { KPI_DEPARTMENT_LABELS, KPI_DICTIONARY, canReadKpi, kpiDepartmentsFor, type KpiDepartment } from "@/lib/kpi/dictionary";
import { formatKpi, statusTone } from "@/lib/kpi/values";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";

const TONE = { good: "bg-emerald-100 text-emerald-900", warn: "bg-amber-100 text-amber-900", muted: "bg-slate-100 text-slate-700", bad: "bg-rose-100 text-rose-900" } as const;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

type Search = Promise<{ department?: string; from?: string; to?: string }>;

// Phase 18 (§53): the canonical KPI dictionary with this period's figures, by department. A figure measured on too
// little of its population, or not captured, says so instead of showing a number.
export default async function KpiDictionaryPage({ searchParams }: { searchParams: Search }) {
  const context = await getSessionContext();
  const departments = kpiDepartmentsFor(context.role);
  if (context.dealerId || !departments.length) redirect("/dashboard");
  const params = await searchParams;
  const today = getBusinessDateBoundaries(new Date()).today;
  const to = params.to && ISO.test(params.to) && params.to <= today ? params.to : today;
  const from = params.from && ISO.test(params.from) && params.from <= to ? params.from : to.slice(0, 8) + "01";
  const department = departments.includes(params.department as KpiDepartment) ? params.department as KpiDepartment : departments[0];
  const result = await kpiDictionaryValuesAction({ from, to });
  const entries = KPI_DICTIONARY.filter((e) => e.department === department);
  const query = (d: string) => `?department=${d}&from=${from}&to=${to}`;
  const measured = result.success ? entries.filter((e) => result.data.items[e.key]?.status === "measured").length : 0;

  return <div className="space-y-5">
    <PageHeader title="KPI dictionary" description="Every KPI defined once, with its formula, sources, owner and calculation version."
      actions={<div className="flex flex-wrap gap-3 text-sm font-bold">
        <Link href="/insights/kpis" className="underline">KPI values</Link>
        <Link href="/dashboard/kpis" className="underline">KPI workspace</Link>
        <a href={`/api/reports/kpi-dictionary/export?from=${from}&to=${to}`} className="underline">Download CSV</a></div>} />

    <form className="flex flex-wrap items-end gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm" method="get">
      <input type="hidden" name="department" value={department} />
      <label className="grid gap-1 font-semibold">From<input type="date" name="from" defaultValue={from} max={today} className="rounded-lg border border-slate-300 px-2 py-1" /></label>
      <label className="grid gap-1 font-semibold">To<input type="date" name="to" defaultValue={to} max={today} className="rounded-lg border border-slate-300 px-2 py-1" /></label>
      <button className="rounded-lg bg-slate-900 px-3 py-1.5 font-bold text-white">Show period</button>
      <p className="text-slate-600">Indian business dates; at most 366 days.</p>
    </form>

    <nav aria-label="Departments" className="flex flex-wrap gap-2">{departments.map((d) =>
      <Link key={d} href={query(d)} aria-current={d === department ? "page" : undefined}
        className={`rounded-full border px-3 py-1 text-sm font-semibold ${d === department ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white"}`}>{KPI_DEPARTMENT_LABELS[d]}</Link>)}
    </nav>

    {!result.success ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{result.error}</p>
      : <p role="status" className="text-sm text-slate-700">{measured} of {entries.length} {KPI_DEPARTMENT_LABELS[department].toLowerCase()} KPIs measured for {from} to {to}.</p>}

    <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
      <table className="w-full min-w-[42rem] text-left text-sm">
        <caption className="sr-only">{KPI_DEPARTMENT_LABELS[department]} KPIs</caption>
        <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-600"><tr>
          <th scope="col" className="min-w-56 px-4 py-2">KPI</th><th scope="col" className="px-4 py-2">Value</th><th scope="col" className="px-4 py-2">Status</th>
          <th scope="col" className="px-4 py-2">Coverage</th><th scope="col" className="px-4 py-2">Version</th></tr></thead>
        <tbody>{entries.map((e) => {
          const item = result.success ? result.data.items[e.key] : undefined;
          const readable = canReadKpi(context.role, e);
          return <tr key={e.key} className="border-t border-slate-100 align-top">
            <td className="px-4 py-3"><Link href={`/insights/kpis/dictionary/${e.key}?from=${from}&to=${to}`} className="font-semibold underline">{e.label}</Link>
              <p className="mt-0.5 max-w-xl text-slate-600">{e.definition}</p></td>
            <td className="whitespace-nowrap px-4 py-3 font-semibold">{e.engine === "workspace" ? <Link href="/dashboard/kpis" className="underline">On the KPI workspace</Link>
              : e.engine === "record" ? <Link href={e.href} className="underline">Per record</Link>
              : !readable ? "Restricted" : formatKpi(item, e.unit)}
              {item?.note && item.status !== "measured" ? <p className="mt-0.5 max-w-xs whitespace-normal text-xs font-normal text-slate-600">{item.note}</p> : null}</td>
            <td className="px-4 py-3">{item ? <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${TONE[statusTone(item.status)]}`}>{item.status.charAt(0).toUpperCase() + item.status.slice(1).replaceAll("_", " ")}</span> : <span className="text-slate-500">—</span>}</td>
            <td className="px-4 py-3">{item?.coverage !== null && item?.coverage !== undefined ? `${item.coverage} %` : e.minCoverage ? `needs ${e.minCoverage} %` : "—"}</td>
            <td className="px-4 py-3 text-slate-600">{e.version}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    <p className="text-sm text-slate-600">The full dictionary is in <code>docs/final-development/17_KPI_DICTIONARY.md</code>. Money figures are shown to owner, admin and accounts only.</p>
  </div>;
}
