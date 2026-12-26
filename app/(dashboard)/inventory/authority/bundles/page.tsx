import { labelize } from "@/types/app";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { inventoryAuthorityAction } from "@/lib/actions/inventory-authority";
import { BUNDLE_FILTERS, INVENTORY_READERS, STATE_LABEL, bundlePageSchema, kg } from "@/lib/inventory/authority";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function InventoryBundlesPage({ searchParams }: { searchParams: Promise<{ state?: string; site_id?: string; search?: string; page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(INVENTORY_READERS as readonly string[]).includes(context.role)) redirect("/inventory");
  const params = await searchParams;
  const state = BUNDLE_FILTERS.find((s) => s === params.state);
  const site = params.site_id && UUID.test(params.site_id) ? params.site_id : undefined;
  const search = (params.search ?? "").trim().slice(0, 60) || undefined;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const result = await inventoryAuthorityAction({ command: "bundles", state, site_id: site, search, page });
  const data = result.success ? bundlePageSchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (next: Record<string, string | number | undefined>) => {
    const q = new URLSearchParams(); const merged = { state, site_id: site, search, page, ...next };
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "" && !(k === "page" && v === 1)) q.set(k, String(v));
    return `/inventory/authority/bundles${q.size ? `?${q}` : ""}`;
  };
  return <div className="space-y-5">
    <PageHeader title="Finished bundle database" description="Every finished bundle held anywhere, its stock state, site, owner, and measured kg beside the theoretical kg from length and section weight."
      backHref="/inventory/authority" backLabel="Stock position" />
    <form className="flex flex-wrap items-end gap-2" action="/inventory/authority/bundles">
      {state ? <input type="hidden" name="state" value={state} /> : null}{site ? <input type="hidden" name="site_id" value={site} /> : null}
      <label className="text-sm font-semibold">Search bundle or profile
        <input name="search" defaultValue={search} maxLength={60} className="mt-1 block min-h-10 rounded-lg border border-slate-300 px-3" /></label>
      <button className="min-h-10 rounded-xl bg-neutral-950 px-4 text-sm font-bold text-white" type="submit">Search</button>
      {site ? <Link className="min-h-10 self-end text-sm font-semibold underline" href={href({ site_id: undefined, page: 1 })}>All sites</Link> : null}
    </form>
    <nav aria-label="Filter by state" className="flex flex-wrap gap-2">
      {([undefined, ...BUNDLE_FILTERS] as const).map((s) => <Link key={s ?? "all"} aria-current={s === state ? "page" : undefined} href={href({ state: s, page: 1 })}
        className={`inline-flex min-h-10 items-center rounded-xl px-3 text-sm font-semibold ${s === state ? "bg-neutral-950 text-white" : "border border-neutral-300 bg-white"}`}>{s ? STATE_LABEL[s] : "All states"}</Link>)}
    </nav>
    {!result.success ? <p role="alert" className={alert}>{result.error}</p>
      : !data ? <p role="alert" className={alert}>The bundles could not be read. Refresh and retry.</p>
      : data.rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600">No bundles match.</p>
      : <div className="overflow-x-auto rounded-3xl border border-slate-200 bg-white"><table className="w-full min-w-[56rem] text-left text-sm">
        <thead><tr className="text-xs uppercase text-slate-500"><th className="p-3">Bundle</th><th className="p-3">Profile</th><th className="p-3">State</th><th className="p-3">Site / rack</th>
          <th className="p-3">Owner</th><th className="p-3">Pieces</th><th className="p-3">Measured</th><th className="p-3">Theoretical</th><th className="p-3">Variance</th></tr></thead>
        <tbody>{data.rows.map((b) => {
          const out = b.variance_percent !== null && Math.abs(b.variance_percent) > b.tolerance_percent;
          return <tr key={b.id} className="border-t">
            <td className="p-3 font-semibold"><Link className="underline" href={`/inventory/retail/${b.id}`}>{b.bundle_number ?? b.id.slice(0, 8)}</Link></td>
            <td className="p-3">{b.profile_code}{b.finish ? <span className="text-xs text-slate-500"> · {labelize(b.finish)}</span> : null}</td>
            <td className="p-3">{STATE_LABEL[b.state] ?? b.state}</td>
            <td className="p-3">{b.site_name ?? "—"}{b.rack ? <span className="text-xs text-slate-500"> · {b.rack}</span> : null}</td>
            <td className="p-3">{b.owner_type === "company" || !b.owner_type ? "Omalco" : `${b.owner_name ?? "Unnamed"} (${b.owner_type})`}</td>
            <td className="p-3">{b.pieces}</td><td className="p-3">{kg(b.measured_kg)}</td><td className="p-3">{kg(b.theoretical_kg)}</td>
            <td className={`p-3 ${out ? "font-bold text-rose-800" : ""}`}>{b.variance_percent === null ? "No section weight" : `${b.variance_percent > 0 ? "+" : ""}${b.variance_percent}% (±${b.tolerance_percent}%)`}</td></tr>;
        })}</tbody>
      </table></div>}
    {data && data.total > 10 ? <nav aria-label="Pages" className="flex items-center justify-between text-sm">
      <span>Page {page} of {pages} · {data.total} bundles</span>
      <span className="flex gap-2">
        {page > 1 ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page - 1 })}>Previous</Link> : null}
        {page < pages ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page + 1 })}>Next</Link> : null}
      </span></nav> : null}
    <p className="text-xs text-slate-500">Measured kg is what the bundle records. Theoretical kg is its length times the profile section weight. A variance outside the profile&apos;s weight tolerance (5 % when none is set) is flagged for review; neither figure is overwritten.</p>
  </div>;
}
