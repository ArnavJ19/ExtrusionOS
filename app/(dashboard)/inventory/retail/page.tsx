import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { DesignateRetailSite, RemoveRetailSite } from "@/components/modules/inventory/retail-sites";
import { getSessionContext } from "@/lib/auth";
import { inventoryAuthorityAction } from "@/lib/actions/inventory-authority";
import { INVENTORY_READERS, RETAIL_DESIGNATORS, inr, kg, reconciled, reconciliationSchema, retailSitesSchema } from "@/lib/inventory/authority";

const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const when = (v: string | null) => v ? new Date(v).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" }) : "—";

export default async function RetailCountersPage({ searchParams }: { searchParams: Promise<{ site_id?: string; page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(INVENTORY_READERS as readonly string[]).includes(context.role)) redirect("/inventory");
  const params = await searchParams;
  const site = params.site_id && UUID.test(params.site_id) ? params.site_id : undefined;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const canDesignate = (RETAIL_DESIGNATORS as readonly string[]).includes(context.role);
  const [sitesResult, recResult] = await Promise.all([
    inventoryAuthorityAction({ command: "retail.sites" }), inventoryAuthorityAction({ command: "retail.reconciliation", site_id: site, page }),
  ]);
  const sites = sitesResult.success ? retailSitesSchema.safeParse(sitesResult.data).data : undefined;
  const rec = recResult.success ? reconciliationSchema.safeParse(recResult.data).data : undefined;
  const pages = rec ? Math.max(1, Math.ceil(rec.total / 10)) : 1;
  const href = (next: Record<string, string | number | undefined>) => {
    const q = new URLSearchParams(); const merged = { site_id: site, page, ...next };
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "" && !(k === "page" && v === 1)) q.set(k, String(v));
    return `/inventory/retail${q.size ? `?${q}` : ""}`;
  };
  return <div className="space-y-5">
    <PageHeader title="Retail counters" description="Factory bundles transferred to a retail counter, split into smaller bundles or single pieces, sold at the counter and invoiced, with a kg balance for each bundle."
      backHref="/inventory/authority" backLabel="Stock position" actions={<>
        <Link className="rounded-xl border bg-white px-4 py-2 text-sm font-bold" href="/quotes/counter-sales">Counter sales</Link>
        <Link className="rounded-xl border bg-white px-4 py-2 text-sm font-bold" href="/tasks/lifecycle/new?action=bundle.split">Split a bundle</Link>
      </>} />

    <section className={`${box} space-y-3`} aria-labelledby="sites-heading">
      <h2 id="sites-heading" className="font-bold">Counters</h2>
      {!sitesResult.success ? <p role="alert" className={alert}>{sitesResult.error}</p>
        : !sites ? <p role="alert" className={alert}>The counters could not be read. Refresh and retry.</p> : <>
        {sites.sites.length === 0 ? <p className="text-sm text-slate-600">No site is designated as a retail counter yet.{canDesignate ? " Designate one below." : " Ask the owner or an admin to designate one."}</p>
          : <ul className="grid gap-3 md:grid-cols-2">{sites.sites.map((s) => <li key={s.site_id} className="space-y-2 rounded-2xl border border-slate-200 p-4">
            <p className="font-semibold"><Link className="underline" href={href({ site_id: s.site_id, page: 1 })}>{s.label}</Link>
              <span className="text-xs font-normal text-slate-500"> · {s.branch}</span></p>
            <dl className="grid grid-cols-3 gap-2 text-sm">
              <div><dt className="text-xs text-slate-500">On hand</dt><dd className="font-semibold">{kg(s.on_hand.kg)}</dd><dd className="text-xs">{s.on_hand.bundles} bundles, {s.on_hand.single_pieces} single pieces</dd></div>
              <div><dt className="text-xs text-slate-500">Received, 30 days</dt><dd className="font-semibold">{kg(s.received_30d.kg)}</dd><dd className="text-xs">{s.received_30d.lines} bundles</dd></div>
              <div><dt className="text-xs text-slate-500">Sold, 30 days</dt><dd className="font-semibold">{kg(s.sold_30d.kg)}</dd>
                <dd className="text-xs">{s.sold_30d.sales} sales{sites.values_visible ? ` · ${inr(s.sold_30d.invoiced)} invoiced, ${inr(s.sold_30d.paid)} paid` : ""}</dd></div>
            </dl>
            {s.note ? <p className="text-xs text-slate-600">{s.note}</p> : null}
            {canDesignate ? <RemoveRetailSite siteId={s.site_id} label={s.label} /> : null}
          </li>)}</ul>}
        {canDesignate ? <div className="border-t pt-3"><h3 className="mb-2 text-sm font-bold">Designate a retail counter</h3><DesignateRetailSite candidates={sites.candidates} /></div> : null}
      </>}
    </section>

    <section className={`${box} space-y-3`} aria-labelledby="rec-heading">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="rec-heading" className="font-bold">Bundles received at counters</h2>
        {site ? <Link className="text-sm font-semibold underline" href={href({ site_id: undefined, page: 1 })}>All counters</Link> : null}</div>
      {!recResult.success ? <p role="alert" className={alert}>{recResult.error}</p>
        : !rec ? <p role="alert" className={alert}>The reconciliation could not be read. Refresh and retry.</p>
        : rec.rows.length === 0 ? <p className="text-sm text-slate-600">No bundle has been received at a retail counter through a transfer.</p>
        : <div className="overflow-x-auto"><table className="w-full min-w-[52rem] text-left text-sm">
          <thead><tr className="text-xs uppercase text-slate-500"><th className="p-2">Bundle</th><th className="p-2">Counter</th><th className="p-2">Received</th><th className="p-2">Started</th>
            <th className="p-2">Sold</th><th className="p-2">On hand</th><th className="p-2">Split variance</th><th className="p-2">Unexplained</th>{rec.values_visible ? <th className="p-2">Invoiced / due</th> : null}</tr></thead>
          <tbody>{rec.rows.map((r) => {
            const b = r.trace.balance; const ok = reconciled(b.unexplained_kg);
            return <tr key={r.bundle_id} className="border-t">
              <td className="p-2 font-semibold"><Link className="underline" href={`/inventory/retail/${r.bundle_id}`}>{r.trace.root.bundle_number ?? r.bundle_id.slice(0, 8)}</Link>
                <span className="block text-xs font-normal text-slate-500">{r.trace.root.profile_code} · {r.trace.bundles} bundles · {r.trace.sales} sales</span></td>
              <td className="p-2">{r.site ?? "—"}</td><td className="p-2">{when(r.received_at)}<span className="block text-xs text-slate-500">{r.transfer_number}</span></td>
              <td className="p-2">{kg(b.started_kg + b.merged_in_kg)}</td><td className="p-2">{kg(b.sold_at_counter_kg + b.dispatched_otherwise_kg)}</td><td className="p-2">{kg(b.on_hand_kg)}</td>
              <td className="p-2">{kg(b.transformation_variance_kg)}</td>
              <td className={`p-2 font-semibold ${ok ? "text-emerald-800" : "text-rose-800"}`}>{ok ? "Reconciled" : kg(b.unexplained_kg)}</td>
              {rec.values_visible ? <td className="p-2">{r.trace.financial ? `${inr(r.trace.financial.invoiced)} / ${inr(r.trace.financial.balance_due)}` : "—"}</td> : null}</tr>;
          })}</tbody></table></div>}
      {rec && rec.total > 10 ? <nav aria-label="Pages" className="flex items-center justify-between text-sm">
        <span>Page {page} of {pages} · {rec.total} bundles</span>
        <span className="flex gap-2">
          {page > 1 ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page - 1 })}>Previous</Link> : null}
          {page < pages ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page + 1 })}>Next</Link> : null}
        </span></nav> : null}
      <p className="text-xs text-slate-500">A single piece is sold by splitting it from its bundle into a one-piece bundle, then selling that bundle at the counter. Both steps keep their own records, labels and ledger movements.</p>
    </section>
  </div>;
}
