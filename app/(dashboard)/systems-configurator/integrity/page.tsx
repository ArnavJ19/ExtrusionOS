import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { configuratorIntegrationAction } from "@/lib/actions/configurator-integration";
import { getSystemsConfiguratorContext } from "@/lib/systems-configurator/access";
import { FINDING_AREAS, integritySummarySchema, type FindingArea } from "@/lib/systems-configurator/integration";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const AREA_LABEL: Record<FindingArea, string> = { engineering: "Profiles and drawings", materials: "Hardware and glass", manufacturing: "Cut list, order and hand-off", commercial: "Quotation and customer" };

// Phase 14 §45: every live configuration checked against the controlled profile, drawing, hardware, glass, quotation,
// customer and order records, so configurator output never runs on uncontrolled data. Read only.
export default async function ConfiguratorIntegrityPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string; area?: string }> }) {
  await getSystemsConfiguratorContext("read");
  const params = await searchParams;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const search = (params.q ?? "").trim().slice(0, 80);
  const area = (FINDING_AREAS as readonly string[]).includes(params.area ?? "") ? params.area as FindingArea : undefined;
  const result = await configuratorIntegrationAction({ command: "summary", page, ...(search ? { search } : {}), ...(area ? { area } : {}) });
  const data = result.success ? integritySummarySchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (next: { page?: number; area?: FindingArea | null }) => {
    const a = next.area === undefined ? area : next.area ?? undefined;
    const q = new URLSearchParams({ ...(search ? { q: search } : {}), ...(a ? { area: a } : {}), ...(next.page && next.page > 1 ? { page: String(next.page) } : {}) });
    return `/systems-configurator/integrity${q.size ? `?${q}` : ""}`;
  };
  return <div className="space-y-5">
    <PageHeader title="Configurator integrity" description="Configurations whose cut list, glass list, hardware or commercial links do not match the controlled records."
      backHref="/systems-configurator" backLabel="Systems configurator" />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>The check could not be read. Refresh and retry.</p> : <>
      <p className="text-sm text-slate-600">{data.checked} live configuration(s) checked (drafts and cancelled ones are not). A section weight within {data.weight_tolerance_percent} % of the profile master is accepted.</p>
      <nav aria-label="Filter by area" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{FINDING_AREAS.map((key) => {
        const count = data.areas[key];
        return <Link key={key} href={href({ area: area === key ? null : key, page: 1 })} aria-current={area === key ? "true" : undefined}
          className={`rounded-2xl border bg-white p-4 hover:border-orange/60 ${area === key ? "border-orange ring-2 ring-orange/30" : "border-slate-200"}`}>
          <p className="text-sm font-semibold text-slate-600">{AREA_LABEL[key]}</p>
          <p className="mt-1 text-2xl font-black tabular-nums">{count?.configurations ?? 0}</p>
          <p className="text-xs text-slate-600">{count ? `${count.findings} finding(s), ${count.high} high` : "No findings"}</p>
        </Link>;
      })}</nav>
      <form className="flex flex-wrap gap-2" role="search">{area ? <input type="hidden" name="area" value={area} /> : null}
        <label className="sr-only" htmlFor="ci-q">Search configurations</label>
        <input id="ci-q" name="q" defaultValue={search} placeholder="Configuration number or project" className="min-h-11 w-72 max-w-full rounded-xl border px-3" />
        <button className="min-h-11 rounded-xl border bg-white px-4 font-semibold">Search</button></form>
      {data.rows.length === 0 ? <p className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-900">
          {search || area ? "No configuration with findings matches." : "Every live configuration uses controlled records."}</p>
        : <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] text-sm">
          <thead className="bg-slate-50 text-left"><tr><th scope="col" className="p-3">Configuration</th><th scope="col" className="p-3">Status</th><th scope="col" className="p-3">Findings</th><th scope="col" className="p-3">What is wrong</th></tr></thead>
          <tbody>{data.rows.map((r) => <tr key={r.configuration_id} className="border-t align-top">
            <td className="p-3"><Link href={r.href} className="font-semibold underline">{r.number ?? "Configuration"}</Link>{r.project ? <span className="block text-xs text-slate-500">{r.project}</span> : null}</td>
            <td className="p-3">{(r.status ?? "").replace(/_/g, " ")}</td>
            <td className="p-3 tabular-nums">{r.findings}{r.high ? <span className="ml-2 rounded-full bg-rose-100 px-2 text-xs font-bold text-rose-900">{r.high} high</span> : null}</td>
            <td className="p-3 text-xs text-slate-600">{r.codes.map((c) => c.replace(/_/g, " ")).join(", ")}</td>
          </tr>)}</tbody></table></div>}
      {pages > 1 ? <nav aria-label="Pages" className="flex items-center gap-3 text-sm">
        {page > 1 ? <Link href={href({ page: page - 1 })} className="underline">Previous</Link> : null}
        <span>Page {page} of {pages}</span>
        {page < pages ? <Link href={href({ page: page + 1 })} className="underline">Next</Link> : null}</nav> : null}
    </>}
  </div>;
}
