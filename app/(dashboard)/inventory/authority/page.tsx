import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { inventoryAuthorityAction } from "@/lib/actions/inventory-authority";
import { INTEGRITY_CODES, INTEGRITY_LABEL, INVENTORY_READERS, STATE_LABEL, BUNDLE_STATES, integrityPageSchema, kg, registerSchema, sitesSchema } from "@/lib/inventory/authority";

const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const BUNDLE_STATE_SET = new Set<string>(BUNDLE_STATES);

export default async function InventoryAuthorityPage() {
  const context = await getSessionContext();
  if (context.dealerId || !(INVENTORY_READERS as readonly string[]).includes(context.role)) redirect("/inventory");
  const [registerResult, sitesResult, integrityResult] = await Promise.all([
    inventoryAuthorityAction({ command: "register" }), inventoryAuthorityAction({ command: "sites" }), inventoryAuthorityAction({ command: "integrity" }),
  ]);
  const register = registerResult.success ? registerSchema.safeParse(registerResult.data).data : undefined;
  const sites = sitesResult.success ? sitesSchema.safeParse(sitesResult.data).data : undefined;
  const integrity = integrityResult.success ? integrityPageSchema.safeParse(integrityResult.data).data : undefined;
  const openCodes = INTEGRITY_CODES.filter((c) => (integrity?.counts[c] ?? 0) > 0);
  return <div className="space-y-5">
    <PageHeader title="Stock position and integrity" description="Every stock state in one place, read from the stock ledger and the records that post to it, with the checks that keep the ledger honest."
      backHref="/inventory" backLabel="Inventory" actions={<>
        <Link className="rounded-xl border bg-white px-4 py-2 text-sm font-bold" href="/inventory/authority/bundles">View bundle database</Link>
        <Link className="rounded-xl border bg-white px-4 py-2 text-sm font-bold" href="/inventory/retail">Retail counters</Link>
      </>} />

    <section className={`${box} space-y-3`} aria-labelledby="integrity-heading">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="integrity-heading" className="font-bold">Needs attention</h2>
        <Link className="text-sm font-semibold underline" href="/inventory/authority/integrity">All integrity checks</Link></div>
      {!integrityResult.success ? <p role="alert" className={alert}>{integrityResult.error}</p>
        : !integrity ? <p role="alert" className={alert}>The integrity checks could not be read. Refresh and retry.</p>
        : openCodes.length === 0 ? <p className="rounded-2xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">No integrity exceptions: balances, allocations, ownership and positions agree with the ledger.</p>
        : <ul className="grid gap-2 sm:grid-cols-2">{openCodes.map((c) => <li key={c}>
          <Link href={`/inventory/authority/integrity?code=${c}`} className="block rounded-2xl border border-slate-200 p-3 hover:bg-slate-50">
            <span className="font-semibold">{INTEGRITY_LABEL[c].label}</span> <span className="rounded-full bg-amber-100 px-2 text-xs font-bold text-amber-900">{integrity.counts[c]}</span>
            <span className="mt-1 block text-xs text-slate-600">{INTEGRITY_LABEL[c].meaning}</span></Link></li>)}</ul>}
    </section>

    <section className={`${box} space-y-3`} aria-labelledby="states-heading">
      <h2 id="states-heading" className="font-bold">Stock states</h2>
      {!registerResult.success ? <p role="alert" className={alert}>{registerResult.error}</p>
        : !register ? <p role="alert" className={alert}>The stock states could not be read. Refresh and retry.</p> : <>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{register.states.map((s) => <li key={s.state} className="rounded-2xl border border-slate-200 p-3">
          <p className="flex items-center justify-between gap-2 font-semibold">
            {BUNDLE_STATE_SET.has(s.state) ? <Link className="underline" href={`/inventory/authority/bundles?state=${s.state}`}>{s.label}</Link> : <span>{s.label}</span>}
            <span className={`rounded-full px-2 text-xs font-bold ${s.ledger_backed ? "bg-emerald-100 text-emerald-900" : "bg-slate-100 text-slate-700"}`}>{s.ledger_backed ? "Ledger-backed" : "Not stock-ledgered"}</span></p>
          <p className="text-lg font-bold">{s.kg !== undefined && s.kg !== null ? kg(s.kg) : `${(s.quantity ?? 0).toLocaleString("en-IN")} ${s.unit}`}
            <span className="ml-2 text-sm font-normal text-slate-600">{s.count.toLocaleString("en-IN")} records</span></p>
          <p className="text-xs text-slate-600">{s.authority}</p></li>)}</ul>
        <ul className="list-disc space-y-1 pl-5 text-xs text-slate-500">{register.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      </>}
    </section>

    <section className={`${box} space-y-3`} aria-labelledby="sites-heading">
      <h2 id="sites-heading" className="font-bold">Finished bundles by site</h2>
      {!sitesResult.success ? <p role="alert" className={alert}>{sitesResult.error}</p>
        : !sites ? <p role="alert" className={alert}>The sites could not be read. Refresh and retry.</p>
        : sites.sites.length === 0 ? <p className="text-sm text-slate-500">No finished bundles are held at any site.</p>
        : <div className="overflow-x-auto"><table className="w-full min-w-[40rem] text-left text-sm">
          <thead><tr className="text-xs uppercase text-slate-500"><th className="p-2">Site</th>{BUNDLE_STATES.map((s) => <th key={s} className="p-2">{STATE_LABEL[s]}</th>)}<th className="p-2">Total</th></tr></thead>
          <tbody>{sites.sites.map((row) => <tr key={row.site_id ?? "none"} className="border-t">
            <td className="p-2 font-semibold">{row.site_id ? <Link className="underline" href={`/inventory/authority/bundles?site_id=${row.site_id}`}>{row.site}</Link> : row.site}
              {row.retail ? <span className="ml-1 rounded-full bg-sky-100 px-2 text-xs font-bold text-sky-900">retail</span> : null}</td>
            {BUNDLE_STATES.map((s) => <td key={s} className="p-2">{row.states[s] ? kg(row.states[s].kg) : "—"}</td>)}
            <td className="p-2 font-semibold">{kg(row.kg)} <span className="text-xs font-normal text-slate-500">({row.bundles})</span></td></tr>)}</tbody>
        </table></div>}
    </section>
  </div>;
}
