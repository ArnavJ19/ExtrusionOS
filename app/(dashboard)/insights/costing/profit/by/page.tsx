import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { commercialControlAction } from "@/lib/actions/commercial-control";
import { DIMENSION_LABEL, FINANCE_ROLES, PROFIT_DIMENSIONS, inr, kg, percent, profitPageSchema } from "@/lib/finance/commercial-control";

const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Phase 11 §34: contribution, gross and net margin by dimension from the existing job costing. Only fully evidenced,
// invoiced jobs count as profit; the rest are listed with what is missing.
export default async function ProfitByDimensionPage({ searchParams }: { searchParams: Promise<{ dimension?: string; from?: string; to?: string; page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(FINANCE_ROLES as readonly string[]).includes(context.role)) redirect("/insights");
  const params = await searchParams;
  const dimension = (PROFIT_DIMENSIONS as readonly string[]).includes(params.dimension ?? "") ? params.dimension as (typeof PROFIT_DIMENSIONS)[number] : "customer";
  const from = DATE.test(params.from ?? "") ? params.from : undefined;
  const to = DATE.test(params.to ?? "") ? params.to : undefined;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const result = await commercialControlAction({ command: "profit.by", dimension, from, to, page });
  const data = result.success ? profitPageSchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (next: Record<string, string | number | undefined>) => {
    const q = new URLSearchParams(); const merged = { dimension, from, to, page: 1, ...next };
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && !(k === "page" && v === 1)) q.set(k, String(v));
    return `/insights/costing/profit/by?${q}`;
  };
  return <div className="space-y-5">
    <PageHeader title="Profit by dimension" description="Contribution, gross and net margin from fully costed, invoiced jobs; jobs still missing evidence are counted separately, never as profit."
      backHref="/insights/costing/profit" backLabel="Actual profit" />
    <form className={`${box} flex flex-wrap items-end gap-3 text-sm`} action="/insights/costing/profit/by">
      <label className="font-semibold">By<select name="dimension" defaultValue={dimension} className="ml-2 min-h-10 rounded-lg border px-2">
        {PROFIT_DIMENSIONS.map((d) => <option key={d} value={d}>{DIMENSION_LABEL[d]}</option>)}</select></label>
      <label className="font-semibold">From<input type="date" name="from" defaultValue={data?.from ?? from} className="ml-2 min-h-10 rounded-lg border px-2" /></label>
      <label className="font-semibold">To<input type="date" name="to" defaultValue={data?.to ?? to} className="ml-2 min-h-10 rounded-lg border px-2" /></label>
      <button type="submit" className="min-h-10 rounded-xl bg-slate-900 px-4 font-bold text-white">Show</button>
    </form>
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>Profit could not be read. Refresh and retry.</p> : <section className={`${box} space-y-3`} aria-labelledby="rows-heading">
      <h2 id="rows-heading" className="font-bold">{DIMENSION_LABEL[dimension]} · {data.from} to {data.to}</h2>
      {data.overhead_per_kg === null ? <p className="text-sm text-slate-600">Net margin appears once the owner sets an overhead rate per good kg on <Link className="underline" href="/settings/authority/coverage">Authority coverage</Link>.</p> : null}
      {data.rows.length === 0 ? <p className="text-sm text-slate-600">No job was completed in this period.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[64rem] text-left text-sm">
        <thead><tr className="text-xs uppercase text-slate-500"><th className="p-2">{DIMENSION_LABEL[dimension]}</th><th className="p-2">Evidenced jobs</th><th className="p-2">Good kg</th><th className="p-2">Revenue</th>
          <th className="p-2">Contribution</th><th className="p-2">Gross</th><th className="p-2">Net</th><th className="p-2">Not yet profit</th></tr></thead>
        <tbody>{data.rows.map((r) => <tr key={r.key} className="border-t align-top">
          <td className="p-2 font-semibold">{r.label}</td>
          <td className="p-2">{r.evidenced_jobs} of {r.jobs}{r.estimated_jobs ? <span className="block text-xs text-amber-800">{r.estimated_jobs} at a standard rate</span> : null}</td>
          <td className="p-2">{kg(r.good_kg)}</td><td className="p-2">{inr(r.revenue)}</td>
          <td className="p-2">{inr(r.contribution)}<span className="block text-xs text-slate-500">{percent(r.contribution, r.revenue)}</span></td>
          <td className="p-2">{inr(r.gross)}<span className="block text-xs text-slate-500">{percent(r.gross, r.revenue)}</span></td>
          <td className="p-2">{inr(r.net)}{r.overhead !== null ? <span className="block text-xs text-slate-500">after {inr(r.overhead)} overhead</span> : null}</td>
          <td className="p-2">{r.unevidenced_jobs ? <><span className="font-semibold">{r.unevidenced_jobs} job(s), {kg(r.unevidenced_kg)}</span>
            <ul className="text-xs text-slate-600">{r.missing.map((m) => <li key={m.reason}>{m.reason} ({m.jobs})</li>)}</ul></> : "—"}</td></tr>)}</tbody></table></div>}
      {data.total > 10 ? <nav aria-label="Pages" className="flex items-center justify-between text-sm"><span>Page {page} of {pages} · {data.total} rows</span>
        <span className="flex gap-2">{page > 1 ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page - 1 })}>Previous</Link> : null}
          {page < pages ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page + 1 })}>Next</Link> : null}</span></nav> : null}
      <p className="text-xs text-slate-500">{data.basis}</p>
    </section>}
  </div>;
}
