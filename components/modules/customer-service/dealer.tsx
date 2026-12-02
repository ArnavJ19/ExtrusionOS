import Link from "next/link";
import { formatDate } from "@/lib/utils/format";
import { type DealerDetail, type DealerHome, type DealerOptions, displayStatus, localNumber, rupees } from "@/lib/customer-service/models";
import { Field, field, gridFields, Pagination, Panel, Pill, Row, SearchForm, serviceLink, table } from "./layout";
import { ServiceForm } from "./service-form";

export const dealerPath = "/portal/dealer";

export function DealerCatalogue({ home, search, page, favourites }: { home: DealerHome; search: string; page: number; favourites: boolean }) {
  const scheme = home.scheme;
  const target = scheme?.target ?? 0;
  const turnover = scheme?.turnover ?? 0;
  return <div className="space-y-5">
    <div className="grid items-start gap-5 lg:grid-cols-[1.2fr_1fr]">
      <Panel title="Quarterly scheme">
        {scheme ? <div className="space-y-3 text-sm">
          <p>Quarter starting {formatDate(scheme.quarter_start)}</p>
          {target > 0 && <div className="space-y-2">
            <p className="flex flex-wrap justify-between gap-2"><strong>Invoiced turnover {rupees(turnover)}</strong><span>Target {rupees(target)}</span></p>
            <progress aria-label="Quarterly turnover progress" className="h-3 w-full accent-emerald-600" value={Math.min(turnover, target)} max={target} />
            <p>Turnover discount earned <strong>{localNumber(scheme.earned_percent ?? 0)}%</strong></p>
          </div>}
          <ul className="flex flex-wrap gap-2" aria-label="Quantity discounts">{[...scheme.slabs].sort((a, b) => a.kg - b.kg).map(s => <li key={s.kg}><Pill>{localNumber(s.kg)} kg · {s.discount}%</Pill></li>)}</ul>
        </div> : <p className="text-sm text-slate-600">No scheme is active for this quarter.</p>}
      </Panel>
      <Panel title="Open orders and shipments">
        {home.orders.length ? <ul className="space-y-2">{home.orders.map(o => <Row key={o.id}>
          <div><Link className={serviceLink} href={`/dealer-orders/${o.id}`}>{o.order_number}</Link>
            <p className="mt-1 text-slate-600">Expected delivery {formatDate(o.expected_delivery_date)}</p>
            {o.pricing && <p className="text-slate-600">Quoted estimate {rupees(o.pricing.estimated_subtotal)} · {o.pricing.quantity_discount}% quantity discount</p>}
            {o.shipments?.map(s => <p key={s.id} className="capitalize">{s.shipment_number} · {displayStatus(s.status)}</p>)}
          </div><Pill>{displayStatus(o.status)}</Pill>
        </Row>)}</ul> : <p className="text-sm text-slate-600">No open dealer orders.</p>}
      </Panel>
    </div>
    <Panel title="Standard mill-finish profiles" description="Factory availability and dealer-held stock use reconciled balances. Rates are per kg before tax.">
      <SearchForm path={dealerPath} search={search} label="Profile code or name">
        <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" name="favourites" value="true" defaultChecked={favourites} /> Favourites only</label>
      </SearchForm>
      {home.catalog.length ? <>
        <div className="overflow-x-auto"><table className={table}><thead><tr>
          {["Profile", "Factory available", "Dealer held", "Rate / kg", "Order kg", "Favourite"].map(h => <th key={h} scope="col">{h}</th>)}
        </tr></thead><tbody>{home.catalog.map(p => <tr key={p.profile_id}>
          <td><p className="font-semibold">{p.profile_code}</p><p className="text-xs text-slate-600">{p.profile_name}</p></td>
          <td className="whitespace-nowrap">{localNumber(p.factory_kg, 3)} kg</td>
          <td className="whitespace-nowrap">{localNumber(p.held_kg, 3)} kg
            {p.review_batches > 0 && <p className="text-xs text-amber-800">{p.review_batches} batches to reconcile</p>}</td>
          <td className="whitespace-nowrap">{rupees(p.rate)}</td>
          <td><input type="number" form="dealer-basket" name={`kg:${p.profile_id}`} min="0" max={p.factory_kg} step="0.001"
            aria-label={`Order kg for ${p.profile_code}`} className={`${field} w-24`} disabled={!p.factory_kg} /></td>
          <td><ServiceForm action="dealer.favourite" label={p.favourite ? "Remove" : "Save"} secondary
            hidden={{ profile: p.profile_id, saved: String(!p.favourite) }} /></td>
        </tr>)}</tbody></table></div>
        <ServiceForm id="dealer-basket" action="dealer.order" label="Submit dealer order" />
      </> : <p className="text-sm text-slate-600">{home.slab ? "No profiles match this view." : "Ask your sales team to assign your price slab."}</p>}
      <Pagination path={dealerPath} page={page} next={home.catalog.length === 10} filters={{ search, favourites: favourites ? "true" : undefined }} />
    </Panel>
  </div>;
}

export function DealerSetup({ options, detail, dealer, canLink }: { options: DealerOptions; detail: DealerDetail; dealer: string; canLink: boolean }) {
  return <div className="space-y-4">
    {canLink && <Panel title="Dealer account and price slab">
      <ServiceForm action="dealer-admin.account" label="Save dealer account" hidden={{ dealer }}>
        <div className={gridFields}>
          <Field label="Billing customer account"><select className={field} name="customer" defaultValue={detail.account?.customer_id ?? ""} required>
            <option value="">Select a dealer customer</option>{options.customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select></Field>
          <Field label="Price slab name"><input className={field} name="slab" required maxLength={80} defaultValue={detail.account?.slab_label ?? ""} /></Field>
        </div>
      </ServiceForm>
    </Panel>}
    {detail.account && <>
      <Panel title="Published rates">
        <ServiceForm action="dealer-admin.rate" label="Publish rate" hidden={{ dealer }}>
          <div className={gridFields}>
            <Field label="Standard profile"><select className={field} name="profile" required defaultValue="">
              <option value="">Select a profile</option>{options.profiles.map(p => <option key={p.id} value={p.id}>{p.profile_code} · {p.profile_name}</option>)}
            </select></Field>
            <Field label="INR per kg"><input className={field} name="rate" type="number" min="0.01" step="0.01" required /></Field>
          </div>
        </ServiceForm>
        <ul className="space-y-2">{detail.rates.map(p => <Row key={p.profile_code}><strong>{p.profile_code} · {p.profile_name}</strong><span>{rupees(p.rate)}/kg</span></Row>)}</ul>
      </Panel>
      <Panel title="Quarterly schemes">
        <ServiceForm action="dealer-admin.scheme" label="Publish quarterly scheme" hidden={{ dealer }}>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Quarter starts"><input className={field} name="quarter" type="date" required /></Field>
            <Field label="Turnover target (INR)"><input className={field} name="target" type="number" min="1" step="0.01" required /></Field>
            <Field label="Turnover discount (%)"><input className={field} name="discount" type="number" min="0" max="100" step="0.01" required /></Field>
          </div>
          <div className={gridFields}>
            <Field label="First minimum order weight (kg)"><input className={field} name="slab-kg-0" type="number" min="0.001" step="0.001" required /></Field>
            <Field label="First quantity discount (%)"><input className={field} name="slab-discount-0" type="number" min="0" max="100" step="0.01" required /></Field>
          </div>
          <details className="rounded-lg border border-slate-200 p-3">
            <summary className="cursor-pointer text-sm font-semibold">Additional quantity slabs</summary>
            {Array.from({ length: 9 }, (_, index) => <div className={`mt-3 ${gridFields}`} key={index}>
              <Field label={`Minimum kg for slab ${index + 2}`}><input className={field} name={`slab-kg-${index + 1}`} type="number" min="0.001" step="0.001" /></Field>
              <Field label={`Discount % for slab ${index + 2}`}><input className={field} name={`slab-discount-${index + 1}`} type="number" min="0" max="100" step="0.01" /></Field>
            </div>)}
          </details>
        </ServiceForm>
        <ul className="space-y-2">{detail.schemes.map(s => <Row key={s.quarter_start}>
          <span>{formatDate(s.quarter_start)} · {rupees(s.target ?? 0)} target</span>
          <span>{s.turnover_discount}% turnover · {s.slabs.length} quantity slabs</span>
        </Row>)}</ul>
      </Panel>
    </>}
  </div>;
}
