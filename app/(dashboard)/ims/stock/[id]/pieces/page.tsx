import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { PieceActions } from "@/components/modules/trade/piece-forms";
import { Empty, Facts, Pager, Problem, Status, Table, Tabs, UUID, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { length, qty, when, words } from "@/lib/trade/model";
import { openDealer, requireTrade, tradeRead, tradeText } from "@/lib/trade/server";

export const metadata = { title: "Pieces of a bundle" };
/** The pieces of one bundle that carry a code of their own. The quantity of the bundle stays the stock figure. */
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Query> }) {
  const t = await tradeText(), { id } = await params, q = await searchParams; if (!UUID.test(id)) notFound();
  const state = ["out", "all"].includes(one(q, "state")) ? one(q, "state") : "in_stock", page = pageOf(q), ctx = await requireTrade("view"), [lot, r] = await Promise.all([tradeRead("lot.get", { id }), tradeRead("pieces", { id, state, page, size: 10 })]);
  if (lot.ok && lot.data.unit_id !== ctx.unit.id) redirect(openDealer(lot.data.unit_id, `/ims/stock/${id}/pieces`));
  if (!lot.ok || !r.ok) return <><PageHeader title={t("Pieces")} backHref={`/ims/stock/${id}`} backLabel={t("Bundle")} /><Problem text={lot.ok ? (r.ok ? "" : r.error) : lot.error} /></>;
  const d = lot.data, p = r.data, path = `/ims/stock/${id}/pieces`;
  return <><PageHeader density="compact" title={t("Pieces of bundle {a}", { a: d.lot.lot_code })} description={`${d.sku} ${d.name}`} backHref={`/ims/stock/${id}`} backLabel={t("Bundle")} />
    <div className="grid min-w-0 gap-4 2xl:grid-cols-[minmax(0,1fr)_28rem]"><div className="min-w-0 space-y-4">
      <section className={panel}><Facts items={[["In the bundle", qty(d.lot.qty, d.uom)], ["Length", length(d.lot.length_mm)], ["Pieces with a code", qty(p.coded)], ["Without a code", qty(p.uncoded)], ["Left, not named", qty(p.over)]]} /></section>
      <section className={panel}><Tabs label={t("Pieces")} items={[["in_stock", "In the bundle"], ["out", "Left"], ["all", "All"]].map(([k, l]) => ({ href: `${path}?state=${k}`, label: t(l), on: state === k }))} />
        {p.rows.length ? <Table caption="Pieces" rows={p.rows} id={x => x.code} cols={[{ label: "Piece", cell: x => <b>{x.code}</b> }, { label: "Status", cell: x => <Status value={x.state} /> }, { label: "Left", cell: x => x.out_at ? <>{t(words(x.why))}<span className="block text-xs text-slate-600">{when(x.out_at)}</span></> : "—" }, { label: "Document", cell: x => x.doc_id ? <Link className="underline" href={`/ims/documents/${x.doc_id}`}>{x.document}</Link> : "—" }, { label: "Code given", cell: x => when(x.coded_at) }]} /> : <Empty>{t("No piece here has a code of its own.")}</Empty>}
        <Pager path={path} query={q} page={page} size={10} total={p.total} /></section>
    </div><aside className="min-w-0" aria-label={t("Actions")}><PieceActions lot={{ id, code: d.lot.lot_code, live: Number(d.lot.qty) > 0 && d.lot.status !== "in_transit", profile: d.kind === "profile" }} pieces={p} /></aside></div></>;
}
