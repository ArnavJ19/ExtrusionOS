import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { kpiDictionaryValuesAction } from "@/lib/actions/kpi-dictionary";
import { KPI_ALIASES, KPI_DEPARTMENT_LABELS, canReadKpi, kpiDepartmentsFor, kpiEntry } from "@/lib/kpi/dictionary";
import { formatKpi } from "@/lib/kpi/values";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const ENGINE = {
  kpi_values: "The shared KPI path (private.kpi_values): command centre, analytics, control tower, MIS pack and its PDF, the KPI workspace and this dictionary.",
  p18: "The department KPI read (private.p18_kpi_values through public.kpi_command): this dictionary and its CSV export.",
  workspace: "The KPI workspace (public.get_kpi_workspace).",
  record: "Computed on each record's own page.",
} as const;
const ALIAS_SOURCE = { metrics: "Insights metric", workspace: "KPI workspace", controlTower: "Control tower" } as const;

// Phase 18 (§53): one KPI with all twelve dictionary fields, this period's figure and the older names it replaces.
export default async function KpiDetailPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !kpiDepartmentsFor(context.role).length) redirect("/dashboard");
  const { key } = await params;
  const entry = kpiEntry(key);
  if (!entry || !kpiDepartmentsFor(context.role).includes(entry.department)) notFound();
  const search = await searchParams;
  const today = getBusinessDateBoundaries(new Date()).today;
  const to = search.to && ISO.test(search.to) && search.to <= today ? search.to : today;
  const from = search.from && ISO.test(search.from) && search.from <= to ? search.from : to.slice(0, 8) + "01";
  const computed = entry.engine === "kpi_values" || entry.engine === "p18";
  const result = computed ? await kpiDictionaryValuesAction({ from, to }) : null;
  const item = result?.success ? result.data.items[entry.key] : undefined;
  const aliases = Object.entries(KPI_ALIASES).flatMap(([source, map]) =>
    Object.entries(map as Record<string, string>).filter(([, canonical]) => canonical === entry.key).map(([name]) => `${ALIAS_SOURCE[source as keyof typeof ALIAS_SOURCE]}: ${name}`));
  const rows: [string, string][] = [
    ["Definition", entry.definition], ["Formula", entry.formula], ["Unit", `${entry.unit}${entry.better === "neutral" ? "" : ` (${entry.better} is better)`}`],
    ["Source records", entry.sources.join(", ")], ["Inclusion", entry.inclusion], ["Exclusion", entry.exclusion], ["Time basis", entry.timeBasis],
    ["Business owner", entry.owner], ["Required evidence", entry.evidence],
    ["Missing data", entry.missingData + (entry.minCoverage ? ` Minimum coverage ${entry.minCoverage} %.` : "")],
    ["Calculation version", entry.version], ["Department", KPI_DEPARTMENT_LABELS[entry.department] + (entry.financial ? " (money: owner, admin and accounts)" : "")],
    ["Computed by", ENGINE[entry.engine]],
  ];

  return <div className="space-y-5">
    <PageHeader title={entry.label} description={`${KPI_DEPARTMENT_LABELS[entry.department]} KPI · ${entry.key}`}
      actions={<div className="flex flex-wrap gap-3 text-sm font-bold">
        <Link href={`/insights/kpis/dictionary?department=${entry.department}&from=${from}&to=${to}`} className="underline">Dictionary</Link>
        <Link href={entry.href} className="underline">Where to act</Link></div>} />
    {computed ? <section aria-labelledby="h-value" className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">
      <h2 id="h-value" className="text-xs font-bold uppercase tracking-wide text-slate-600">{from} to {to}</h2>
      {result && !result.success ? <p role="alert" className="mt-2 font-semibold text-amber-900">{result.error}</p> : <>
        <p className="mt-1 text-2xl font-bold">{canReadKpi(context.role, entry) ? formatKpi(item, entry.unit) : "Restricted"}</p>
        {item?.note ? <p className="mt-1 text-slate-700">{item.note}</p> : null}
        <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-slate-700">
          {item?.numerator !== null && item?.numerator !== undefined ? <div><dt className="inline font-semibold">Numerator </dt><dd className="inline">{item.numerator}</dd></div> : null}
          {item?.denominator !== null && item?.denominator !== undefined ? <div><dt className="inline font-semibold">Denominator </dt><dd className="inline">{item.denominator}</dd></div> : null}
          {item?.coverage !== null && item?.coverage !== undefined ? <div><dt className="inline font-semibold">Coverage </dt><dd className="inline">{item.coverage} %</dd></div> : null}
        </dl>
        {item?.buckets ? <dl className="mt-2 grid grid-cols-2 gap-1 sm:grid-cols-5">{Object.entries(item.buckets).map(([bucket, amount]) =>
          <div key={bucket} className="rounded-lg bg-slate-50 p-2"><dt className="text-xs text-slate-600">{bucket.replace("_", "–").replace("not–due", "Not due")}</dt>
            <dd className="font-semibold">{formatKpi({ value: amount, status: "measured" }, "INR")}</dd></div>)}</dl> : null}
      </>}
    </section> : <p className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm">{entry.engine === "workspace"
      ? <>This figure is shown on the <Link href="/dashboard/kpis" className="font-semibold underline">KPI workspace</Link>.</>
      : <>This measure is computed on each record&apos;s page. <Link href={entry.href} className="font-semibold underline">Open</Link></>}</p>}
    <section aria-labelledby="h-def" className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
      <h2 id="h-def" className="sr-only">Definition</h2>
      <table className="w-full text-left text-sm"><tbody>{rows.map(([label, value]) =>
        <tr key={label} className="border-t border-slate-100 first:border-t-0 align-top">
          <th scope="row" className="w-48 bg-slate-50 px-4 py-2 font-semibold text-slate-700">{label}</th><td className="px-4 py-2">{value}</td></tr>)}</tbody></table>
    </section>
    {aliases.length ? <p className="text-sm text-slate-600">Also shown as: {aliases.join(" · ")}.</p> : null}
  </div>;
}
