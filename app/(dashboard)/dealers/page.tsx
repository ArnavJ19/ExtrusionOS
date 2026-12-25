import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Empty, Filters, Pager, Problem, Search, Status, Table, Tabs, linkBtn, mainBtn, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { money, qty } from "@/lib/trade/model";
import { openDealer, tradeRead } from "@/lib/trade/server";

export const metadata = { title: "Dealers" };
const VIEWS = [["", "Open"], ["no_system", "Without a system"], ["closed", "Closed"]] as const, SIZE = 10;
/** Every dealer of Omalco. Each open one is a complete inventory system of its own. */
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams, r = await tradeRead("dealers"), view = VIEWS.some(v => v[0] === one(q, "view")) ? one(q, "view") : "", search = one(q, "search").toLowerCase(), page = pageOf(q);
  if (!r.ok) return <><PageHeader title="Dealers" /><Problem text={r.error} /></>;
  const all: any[] = r.data.rows, list = all.filter(d => d.status === (view || "open") && (!search || [d.name, d.code, d.city, d.phone, d.contact_person].join(" ").toLowerCase().includes(search)));
  return <><PageHeader title="Dealers" description="Each dealer has its own inventory and billing system, with its own stock, customers, prices and people. No dealer can see another." actions={<Link className={mainBtn} href="/dealers/new">Add a dealer</Link>} />
    <Tabs label="Show" items={VIEWS.map(([k, l]) => ({ href: `/dealers${k ? `?view=${k}` : ""}`, label: `${l} (${all.filter(d => d.status === (k || "open")).length})`, on: k === view }))} />
    <section className={panel}><Filters path="/dealers" keep={{ view }}><Search value={one(q, "search")} label="Name, code, city or phone" /></Filters>
      {list.length ? <Table caption="Dealers" id={d => d.dealer_id} rows={list.slice((page - 1) * SIZE, page * SIZE)} cols={[{ label: "Dealer", cell: d => <>{d.unit_id ? <Link className="font-bold underline" href={`/dealers/${d.unit_id}`}>{d.name}</Link> : <b>{d.name}</b>}<span className="block text-xs text-slate-600">{[d.code, d.city, d.contact_person].filter(Boolean).join(" · ")}</span></> }, { label: "Status", cell: d => <Status value={d.status === "open" ? d.onboarded_at ? "active" : "onboarding_pending" : d.status} /> },
        ...(view === "no_system" ? [] : [{ label: "Logins", num: true, cell: (d: any) => qty(d.logins) }, { label: "Stock", num: true, cell: (d: any) => qty(d.stock_kg, "kg", 0) }, { label: "Sales this month", num: true, cell: (d: any) => money(d.sales_month) }, { label: "Requests to Omalco", num: true, cell: (d: any) => qty(d.requests) }, { label: "Alerts", num: true, cell: (d: any) => qty(d.alerts) }]),
        { label: "", cell: d => d.unit_id ? <a className={linkBtn} href={openDealer(d.unit_id, "/ims")}>Open its system</a> : <Link className={linkBtn} href={`/dealers/new?dealer=${d.dealer_id}`}>Give it a system</Link> }]} /> : <Empty>{all.length ? "No dealer matches." : "No dealer yet. Add the first one."}</Empty>}<Pager path="/dealers" query={q} page={page} size={SIZE} total={list.length} /></section></>;
}
