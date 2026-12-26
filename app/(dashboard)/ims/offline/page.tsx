import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Empty, Filters, Pager, Problem, Search, Table, Tabs, linkBtn, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { Fold } from "@/components/modules/trade/kit";
import { OfflineCopy, SlipActions } from "@/components/modules/trade/service-forms";
import { can, length, money, when } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Work offline" };
const STATES: Record<string, string> = { review: "Needs a decision", posted: "Billed", closed: "Settled another way" };
/** The copy on this device (drawn by the offline provider above) and the sales that were made without a connection. */
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const ctx = await requireTrade("view"), q = await searchParams, t = await tradeText(), status = Object.hasOwn(STATES, one(q, "status")) ? one(q, "status") : "", page = pageOf(q), search = one(q, "search"), sees = can(ctx, "sell", "close_day", "finance_view"), r = sees ? await tradeRead("offline.slips", { page, search, ...(status ? { status } : {}) }) : null, waiting = r?.ok ? r.data.rows.filter((x: any) => x.can_settle) : [];
  return <><PageHeader density="compact" title={t("Work offline")} actions={<>{can(ctx, "sell") ? <Link className={linkBtn} href="/ims/counter">{t("Counter sale")}</Link> : null}<Link className={linkBtn} href="/ims/scan">{t("Scan")}</Link></>} />
    <OfflineCopy />
    {!r ? null : !r.ok ? <Problem text={r.error} /> : <section className={panel}><h2 className="mb-3 font-bold">{t("Sales made without a connection")}</h2><Tabs label={t("Status")} items={[{ href: "/ims/offline", label: t("All"), on: !status }, ...Object.entries(STATES).map(([k, v]) => ({ href: `/ims/offline?status=${k}`, label: `${t(v)}${k === "review" && r.data.review ? ` (${r.data.review})` : ""}`, on: k === status }))]} /><Filters path="/ims/offline" keep={{ status }}><Search value={search} label={t("Slip, bill or customer")} /></Filters>
      {waiting.length ? <div className="mb-4 space-y-2">{waiting.map((x: any) => <Fold key={x.id} open title={`${x.slip_no} · ${x.party ?? ""} · ${money(x.amount)}`}><p className="mb-2 text-sm font-semibold text-amber-900">{x.problem}</p><ul className="mb-3 text-sm">{x.lines.map((l: any, i: number) => <li key={i}>{l.sku} {l.length_mm ? length(l.length_mm) : ""} x {l.qty}</li>)}</ul><SlipActions r={x} /></Fold>)}</div> : null}
      {r.data.rows.length ? <Table caption={t("Sales made without a connection")} rows={r.data.rows} cols={[{ label: t("Slip"), cell: x => <b>{x.slip_no}</b> }, { label: t("Customer"), cell: x => x.party ?? "—" }, { label: t("Amount"), num: true, cell: x => money(x.amount) }, { label: t("Status"), cell: x => <><b>{t(STATES[x.status])}</b>{x.problem && x.status === "review" ? <span className="block text-xs">{x.problem}</span> : null}{x.note ? <span className="block text-xs">{x.note}</span> : null}</> }, { label: t("Bill"), cell: x => x.doc_id ? <Link className="underline" href={`/ims/documents/${x.doc_id}`}>{x.doc_no}</Link> : "—" }, { label: t("Made by"), cell: x => <>{x.by}<span className="block text-xs text-slate-600">{when(x.at)}, {x.site}</span></> }]} /> : <Empty>{t("No offline sale yet.")}</Empty>}<Pager path="/ims/offline" query={q} page={page} size={r.data.size} total={r.data.total} /></section>}</>;
}
