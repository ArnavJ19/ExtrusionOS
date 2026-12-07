import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowDownUp, Boxes, ClipboardCheck, MapPin, ScanLine } from "lucide-react";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { RackLabel, RackMove, RackRegistration, ScheduleRackCount, SignOpeningCount, MapBilletIdentity, StockForm } from "@/components/modules/inventory/warehouse-forms";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { formatCurrency, formatDate } from "@/lib/utils/format";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import {
  accuracyRows, ageingRows, billetResult, bundleRows, countRows, ledgerRows, packagingRows, reconciliationRuns,
  stockManagers, stockQuantity, stockReaders, stockSigners, stockView, stockViews, warehouseResult,
  type StockView, type WarehouseResult,
} from "@/lib/inventory/warehouse";

type Query = { view?: string; page?: string; q?: string; site?: string; rack?: string };
const path = "/inventory/warehouse";
const panel = "min-w-0 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5";
const table = "industrial-table min-w-[650px]";
const linkClass = "inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:border-slate-400";
const bands = ["0–30 days", "31–90 days", "91–180 days", "Over 180 days"];
const stateName: Record<string, string> = {
  difference: "Balance difference", opening_count_due: "Physical count due", legacy_projection: "Legacy projection",
  matched: "Matched", missing_inventory: "No matching inventory item", unit_mismatch: "Units differ",
  ambiguous_mapping: "Ambiguous mapping", balance_mismatch: "Balances differ",
};
const kindName: Record<string, string> = { inventory_item: "Inventory", packaging: "Packaging projection", finished_profile: "Finished profile",
  foundry_billet: "Physical billet", legacy_billet: "Legacy billet", scrap: "Scrap", foundry_source: "Foundry input", maintenance_spare: "Maintenance spare",
  customer_metal: "Customer metal", short_length: "Short-length lot" };

function href(query: Query) {
  const params = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => Boolean(entry[1])));
  return params.size ? `${path}?${params}` : path;
}

function Status({ value }: { value: string }) {
  const green = ["matched", "available", "released", "closed"].includes(value);
  return <span className={`inline-flex rounded-lg px-2.5 py-1 text-xs font-bold ${green ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-950"}`}>
    {stateName[value] ?? value.replaceAll("_", " ")}
  </span>;
}

function Empty({ children }: { children: string }) {
  return <p className={`${panel} text-sm text-slate-600`}>{children}</p>;
}

function PageLinks({ base, page, total }: { base: Query; page: number; total: number }) {
  const pages = Math.max(1, Math.ceil(total / 10));
  return <nav aria-label="Stock register pagination" className="flex flex-wrap items-center justify-between gap-3 text-sm">
    <p className="font-semibold text-slate-600">{total.toLocaleString("en-IN")} records · Page {page} of {pages}</p>
    <div className="flex gap-2">{page > 1 ? <Link className={linkClass} href={href({ ...base, page: String(page - 1) })}>Previous page</Link> : null}
      {page < pages ? <Link className={linkClass} href={href({ ...base, page: String(page + 1) })}>Next page</Link> : null}</div>
  </nav>;
}

function Filters({ view, q, site, rack, data }: { view: StockView; q: string; site?: string; rack?: string; data?: WarehouseResult }) {
  if (view === "counts") return null;
  return <form className={`${panel} flex flex-wrap items-end gap-3`} action={path}>
    <input type="hidden" name="view" value={view} />{rack ? <input type="hidden" name="rack" value={rack} /> : null}
    <label className="grid min-w-0 flex-1 gap-1 text-sm font-semibold sm:min-w-52">Search stock
      <input className="form-input min-h-11" name="q" maxLength={100} defaultValue={q} placeholder={view === "billets" ? "Legacy lot number" : "Profile, finish, length or label"} />
    </label>
    {data && ["warehouse", "ledger", "offcuts"].includes(view) ? <label className="grid flex-1 gap-1 text-sm font-semibold sm:max-w-xs">Site
      <select className="form-input min-h-11" name="site" defaultValue={site ?? ""}><option value="">All sites</option>
        {data.sites.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
    </label> : null}
    <button className="min-h-11 rounded-xl bg-charcoal px-4 text-sm font-bold text-white">Apply filters</button>
    {q || site || rack ? <Link className={linkClass} href={href({ view })}>Clear filters</Link> : null}
  </form>;
}

function Warehouse({ data, query, manage, offcuts }: { data: WarehouseResult; query: Query; manage: boolean; offcuts: boolean }) {
  const bundles = bundleRows.safeParse(data.rows);
  const ageing = ageingRows.safeParse(data.summary.ageing);
  if (!bundles.success || !ageing.success) return <Empty>Stock details could not be read.</Empty>;
  const selected = data.racks.find(rack => rack.id === query.rack);
  return <>
    {!offcuts ? <section aria-labelledby="ageing-heading" className={panel}>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2"><h2 id="ageing-heading" className="text-lg font-bold">Stock ageing</h2>
        <p className="text-xs font-medium text-slate-500">Reference value uses the profile’s base rate.</p></div>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{bands.map((band, index) => {
        const row = ageing.data.find(item => item.bucket === index);
        return <div key={band} className={`min-w-0 rounded-xl border p-3 ${index === 3 ? "border-orange-200 bg-orange-50" : "border-slate-100 bg-slate-50"}`}>
          <p className="text-xs font-semibold text-slate-600">{band}</p>
          <p className="mt-1 text-lg font-black tabular-nums text-slate-950">{stockQuantity(row?.kg ?? 0)}</p>
          <p className="break-words text-sm font-semibold text-slate-700">{row?.value == null ? (row ? "Rate unavailable" : formatCurrency(0)) : formatCurrency(row.value)}</p>
          {row && row.unpriced_kg > 0 && row.value !== null ? <p className="text-xs text-slate-600">{stockQuantity(row.unpriced_kg)} without a rate</p> : null}
        </div>;
      })}</div>
    </section> : null}
    {!offcuts ? <section aria-labelledby="racks-heading" className={panel}>
      <div className="mb-3 flex items-center gap-2"><MapPin className="size-4 text-orange" aria-hidden="true" /><h2 id="racks-heading" className="text-lg font-bold">Racks and bins</h2></div>
      {!data.racks.length ? <p className="text-sm text-slate-600">No racks are registered for this site.</p> : <div className="grid grid-cols-2 gap-2 lg:grid-cols-4 xl:grid-cols-6">
        {data.racks.map(rack => <div key={rack.id} className={`min-w-0 rounded-xl border p-3 ${rack.id === query.rack ? "border-orange-400 bg-orange-50" : "border-slate-200 bg-slate-50"}`}>
          <Link className="block min-h-11 break-words rounded text-sm font-bold text-slate-950 hover:underline" href={href({ ...query, rack: rack.id })} aria-current={rack.id === query.rack ? "true" : undefined}>
            {rack.name}<span className="block text-xs font-medium text-slate-600">{rack.code} · {rack.bundles} {rack.bundles === 1 ? "bundle" : "bundles"}</span>
          </Link><RackLabel name={rack.name} code={rack.code} />
        </div>)}
      </div>}
      {manage ? <details className="mt-4 rounded-xl border border-slate-200 p-3"><summary className="min-h-8 cursor-pointer text-sm font-bold">Register a rack</summary>
        {data.sites.length ? <RackRegistration sites={data.sites} /> : <Link className={linkClass} href="/settings/enterprise">Set up a site</Link>}</details> : null}
    </section> : null}
    <section aria-labelledby="bundle-register" className={panel}>
      <h2 id="bundle-register" className="mb-3 text-lg font-bold">{offcuts ? "Saw offcuts" : selected ? `Bundles in ${selected.name}` : "Bundle register"}</h2>
      {!bundles.data.length ? <p className="text-sm text-slate-600">No bundles match the current filters.</p> : <ul className="divide-y divide-slate-100">
        {bundles.data.map(row => <li key={row.id} className="grid min-w-0 gap-3 py-4 first:pt-1 last:pb-0 lg:grid-cols-[1.3fr_1fr_1fr]">
          <div className="min-w-0"><p className="break-words text-base font-bold text-slate-950">{row.label ?? row.profile_code}</p>
            <p className="text-sm text-slate-600">{row.profile_code} · {row.profile_name}</p>
            <p className="text-xs font-semibold text-slate-500">{row.finish ?? "Finish unrecorded"} · {row.temper ?? "Temper unrecorded"}</p>
            {offcuts && row.origin_reference ? <p className="mt-1 break-all text-xs text-slate-500">Cutting run {row.origin_reference}</p> : null}</div>
          <div><p className="text-sm font-semibold">{row.pieces} pcs{row.piece_length_m === null ? "" : ` × ${row.piece_length_m} m`}</p>
            <p className="text-sm"><b>{stockQuantity(row.actual_kg)}</b> actual</p><p className="text-xs text-slate-600">{stockQuantity(row.theoretical_kg)} theoretical</p></div>
          <div><p className="mb-1 break-words text-sm font-semibold">{row.location ?? "Location unassigned"} · {row.age_days} days</p>
            <div className="flex flex-wrap items-center gap-1"><Status value={row.status} />{row.qc_status ? <Status value={row.qc_status} /> : null}</div></div>
          {manage && row.status !== "in_transit" ? <details className="rounded-xl bg-slate-50 p-3 lg:col-span-3">
            <summary className="flex min-h-8 cursor-pointer items-center gap-2 text-sm font-semibold"><ScanLine className="size-4" aria-hidden="true" /> Put away or pick {row.label ?? row.profile_code}</summary>
            <RackMove batch={row.id} label={row.label ?? row.profile_code} location={row.location} /></details> : null}
        </li>)}
      </ul>}
    </section>
  </>;
}

function Ledger({ data, sign }: { data: WarehouseResult; sign: boolean }) {
  const rows = ledgerRows.safeParse(data.rows);
  const runs = reconciliationRuns.safeParse(data.summary.runs);
  if (!rows.success || !runs.success) return <Empty>The stock ledger could not be read.</Empty>;
  const latest = runs.data[0];
  return <>
    {latest ? <section className={`${panel} grid gap-2 sm:grid-cols-4`}>
      <p className="font-bold">Nightly reconciliation<br /><span className="text-sm font-medium text-slate-600">{formatDate(latest.business_date)}</span></p>
      <p className="text-sm"><b className="block text-xl">{latest.counts.balance_differences}</b> Balance differences</p>
      <p className="text-sm"><b className="block text-xl">{latest.counts.opening_counts_due}</b> Opening counts due</p>
      <p className="text-sm"><b className="block text-xl">{latest.counts.packaging_differences}</b> Packaging differences</p>
    </section> : null}
    {!rows.data.length ? <Empty>No stock accounts match the filters.</Empty> : <div className={panel}>
      <h2 className="mb-3 text-lg font-bold">Stock accounts</h2>
      <ul className="divide-y divide-slate-100">{rows.data.map(row => <li key={row.id} className="grid gap-3 py-4 first:pt-1 last:pb-0 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1fr]">
        <div><Link className="break-words font-bold underline decoration-slate-300 underline-offset-4" href={`${path}/ledger/${row.id}`}>{row.label}</Link><p className="text-xs font-semibold text-slate-600">{kindName[row.material_kind] ?? row.material_kind}</p></div>
        <div className="text-sm"><p><b>{stockQuantity(row.ledger_quantity, row.unit)}</b> ledger</p><p className="text-slate-600">{stockQuantity(row.source_quantity, row.unit)} source</p></div>
        <div><Status value={row.state} /><p className="mt-1 text-xs text-slate-600">{(row.placement.owner_type ?? "company").replaceAll("_", " ")} · {row.placement.location ?? "Unassigned location"}</p></div>
        {sign && row.state === "opening_count_due" ? <details className="rounded-xl bg-slate-50 p-3 sm:col-span-2 lg:col-span-3"><summary className="mb-2 cursor-pointer text-sm font-bold">Review physical opening</summary>
          <SignOpeningCount id={row.id} unit={row.unit} includePieces={row.material_kind === "finished_profile"} />
        </details> : null}
      </li>)}</ul>
    </div>}
  </>;
}

function CountProgramme({ data, manage }: { data: WarehouseResult; manage: boolean }) {
  const rows = countRows.safeParse(data.rows);
  const accuracy = accuracyRows.safeParse(data.summary.accuracy);
  if (!rows.success || !accuracy.success) return <Empty>The count programme could not be read.</Empty>;
  return <>
    {manage ? <section className={`${panel} space-y-3`}><h2 className="text-lg font-bold">Schedule blind rack counts</h2>
      {data.racks.length ? <ScheduleRackCount racks={data.racks} today={getBusinessDateBoundaries().today} /> : <p className="text-sm text-slate-600">Register a stock rack before scheduling.</p>}
      <StockForm command="counts.open" submit="Open due counts" />
    </section> : null}
    <section className={panel}><h2 className="mb-3 text-lg font-bold">Monthly first-count accuracy</h2>
      {accuracy.data.length ? <div className="grid gap-2 sm:grid-cols-3">{accuracy.data.map(month => <div className="rounded-xl bg-slate-50 p-3" key={month.month_start}>
        <p className="text-sm font-semibold">{month.month_start.slice(0, 7)}</p><p className="text-xl font-bold">{formatFixedDecimal(month.matched * 100 / month.observed, 1)}%</p><p className="text-xs text-slate-600">{month.matched} of {month.observed} bundles matched</p>
      </div>)}</div> : <p className="text-sm text-slate-600">Accuracy appears after a scheduled count closes.</p>}
    </section>
    <section className={panel}><h2 className="mb-3 flex items-center gap-2 text-lg font-bold"><ClipboardCheck className="size-5 text-orange" aria-hidden="true" /> Rack count schedule</h2>
      {!rows.data.length ? <p className="text-sm text-slate-600">No rack counts are scheduled.</p> : <ul className="divide-y">{rows.data.map(row => <li className="flex flex-wrap items-center justify-between gap-2 py-3" key={row.rack_id}>
        <div><p className="font-bold">{row.location_name}</p><p className="text-sm text-slate-600">{row.priority === "high_value" ? "High value" : "Standard"} · Every {row.interval_days} days · Next {formatDate(row.next_due)}</p></div>
        {row.count_id ? <Link className={linkClass} href={`/tasks/assurance/counts/${row.count_id}`}>{row.status === "open" ? "Open blind count" : "View count record"}</Link> : <Status value="scheduled" />}
      </li>)}</ul>}
    </section>
  </>;
}

function Packaging({ data }: { data: WarehouseResult }) {
  const rows = packagingRows.safeParse(data.rows);
  if (!rows.success || !rows.data.length) return <Empty>No packaging projections match the filters.</Empty>;
  return <section className={`${panel} overflow-x-auto`}><table className={table}><caption className="sr-only">Packaging and inventory reconciliation</caption>
    <thead><tr><th>Material</th><th>Packing balance</th><th>Inventory balance</th><th>Reconciliation</th></tr></thead>
    <tbody>{rows.data.map(row => <tr key={row.id}><td className="font-bold">{row.label}</td><td>{stockQuantity(row.packaging_quantity, row.unit)}</td><td>{stockQuantity(row.inventory_quantity, row.unit)}</td><td><Status value={row.state} /></td></tr>)}</tbody>
  </table></section>;
}

export default async function WarehousePage({ searchParams }: { searchParams: Promise<Query> }) {
  const context = await getSessionContext();
  if (context.dealerId || !stockReaders.includes(context.role)) redirect("/inventory");
  const raw = await searchParams;
  const view = stockView.catch("warehouse").parse(raw.view);
  const q = typeof raw.q === "string" ? raw.q.trim().slice(0, 100) : "";
  const site = z.string().guid().optional().catch(undefined).parse(raw.site);
  const rack = z.string().guid().optional().catch(undefined).parse(raw.rack);
  const page = Math.min(100000, Math.max(1, Number.parseInt(raw.page ?? "1", 10) || 1));
  const query = { view, q, site, rack };
  const db = await createClient();
  const response = view === "billets"
    ? await db.rpc("get_billet_identity_reconciliation", { p_page: page, p_search: q })
    : await db.rpc("get_stock_workspace", { p_view: view, p_page: page, p_search: q, p_site: site ?? null, p_rack: rack ?? null });
  const payload = response.error ? null : response.data;
  const stock = warehouseResult.safeParse(payload);
  const billets = billetResult.safeParse(payload);
  const manage = stockManagers.includes(context.role);
  const current = view === "billets" ? (billets.success ? billets.data : null) : (stock.success ? stock.data : null);
  return <div className="space-y-4">
    <PageHeader title={stockViews[view]} backHref="/inventory" backLabel="Inventory" density="compact"
      actions={<><Link className={linkClass} href="/tasks/specialist/database?view=transfers"><ArrowDownUp className="size-4" aria-hidden="true" /> Transfers</Link>
        <Link className={linkClass} href="/tasks/specialist/database?view=tolling"><Boxes className="size-4" aria-hidden="true" /> Customer metal</Link>
        {view === "offcuts" ? <Link className={linkClass} href="/dealer-inventory/short-lengths">Clearance and dealer prices</Link> : null}</>} />
    <nav aria-label="Stock workspace" className="flex flex-wrap gap-2">{Object.entries(stockViews).map(([code, title]) =>
      <Link key={code} href={href({ view: code })} aria-current={view === code ? "page" : undefined}
        className={`inline-flex min-h-10 items-center rounded-xl px-3 text-sm font-bold ${view === code ? "bg-charcoal text-white" : "border border-slate-200 bg-white text-slate-700"}`}>{title}</Link>)}</nav>
    {!current ? <p role="alert" className="rounded-xl bg-rose-50 p-4 text-sm font-semibold text-rose-900">The stock workspace is unavailable. Refresh to retry.</p> : <>
      <Filters view={view} q={q} site={site} rack={rack} data={stock.success ? stock.data : undefined} />
      {stock.success && (view === "warehouse" || view === "offcuts") ? <Warehouse key={`${site}:${rack}`} data={stock.data} query={query} manage={manage} offcuts={view === "offcuts"} /> : null}
      {stock.success && view === "ledger" ? <Ledger data={stock.data} sign={stockSigners.includes(context.role)} /> : null}
      {stock.success && view === "counts" ? <CountProgramme data={stock.data} manage={manage} /> : null}
      {stock.success && view === "packaging" ? <Packaging data={stock.data} /> : null}
      {billets.success && view === "billets" ? <section className={panel}><h2 className="mb-3 text-lg font-bold">Legacy billet lots</h2>
        {billets.data.rows.length ? <ul className="divide-y divide-slate-100">{billets.data.rows.map(row => <li key={row.id} className="space-y-3 py-4">
          <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-bold">{row.batch_number}</p><p className="text-sm text-slate-600">{row.alloy} · {row.temper ?? "Temper unrecorded"}</p></div>
            <Status value={row.reconciled_at ? "matched" : "Counted lot required"} /></div>
          <p className="text-sm"><b>{stockQuantity(row.historical_available_kg)}</b> historical · <b>{stockQuantity(row.physical_available_kg)}</b> physically available</p>
          <p className="text-xs text-slate-600">{row.laboratory_requests} lab requests · {row.incoming_releases} incoming releases</p>
          {!row.reconciled_at && ["owner", "admin", "inventory_manager"].includes(context.role) ? <details className="rounded-xl bg-slate-50 p-3">
            <summary className="mb-2 cursor-pointer text-sm font-bold">Reconcile {row.batch_number}</summary><MapBilletIdentity legacy={row.id} /></details> : null}
        </li>)}</ul> : <p className="text-sm text-slate-600">No legacy lots match the filters.</p>}
      </section> : null}
      <PageLinks base={query} page={page} total={current.total} />
    </>}
  </div>;
}
