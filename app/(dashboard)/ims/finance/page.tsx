import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Fold } from "@/components/modules/trade/kit";
import { CostForm, FinanceExport } from "@/components/modules/trade/master-forms";
import { Empty, Pager, Problem, Table, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { can, day, money, qty, when, words } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Accounting entries" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const t = await tradeText();
  const q = await searchParams, ctx = await requireTrade("finance_view"), page = pageOf(q), r = await tradeRead("finance", { page }), edit = can(ctx, "finance");
  return <><PageHeader density="compact" title={t("Accounting entries")} description={t("Balanced entries made by each posted document, for your accounting software. This is not a statutory ledger.")} />{!r.ok ? <Problem text={r.error} /> : <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]"><section className={panel}>{r.data.rows.length ? <Table caption="Entries" rows={r.data.rows} cols={[{ label: "Entry", cell: x => <b>{t(words(x.kind))}</b> }, { label: "Date", cell: x => day(x.day) }, { label: "Document", cell: x => x.doc_id ? <Link className="underline" href={`/ims/documents/${x.doc_id}`}>{x.doc_no}</Link> : "—" }, { label: "Ledgers", cell: x => <ul>{x.legs.map((l: any, i: number) => <li key={i}>{l.dr ? t("Dr") : t("Cr")} {l.ledger} {money(l.dr ?? l.cr)}</li>)}</ul> }, { label: "Amount", num: true, cell: x => money(x.amount) }]} /> : <Empty>{t("No entry yet.")}</Empty>}<Pager path="/ims/finance" query={q} page={page} size={10} total={r.data.total} /></section>
    <aside className="space-y-3"><section className={panel}><h2 className="font-bold">{t("Export")}</h2><p className="mb-3 mt-1 text-sm">{t("{a} entries were never exported. Each entry goes out once.", { a: qty(r.data.waiting) })}</p>{edit ? <FinanceExport today={ctx.today} /> : null}<ul className="mt-4 space-y-1 text-sm">{r.data.exports.map((e: any) => <li key={e.id}><a className="font-bold underline" href={`/api/ims/finance/${e.id}`}>{t("{a} to {b}", { a: day(e.from), b: day(e.to) })}</a>{t(": {a} entries", { a: qty(e.count) })}<span className="block text-xs text-slate-600">{when(e.at)}</span></li>)}</ul></section>
      {r.data.uncosted?.length ? <section className={panel}><h2 className="mb-2 font-bold">{t("Stock without a cost")}</h2><p className="mb-3 text-sm">{t("It is left out of the stock value and margins until its cost is entered.")}</p><div className="space-y-2">{r.data.uncosted.map((x: any) => edit ? <Fold key={x.id} title={`${x.sku}: ${qty(x.qty, x.uom)}${x.doc ? ` · ${x.doc}` : ""}`}><CostForm row={x} /></Fold> : <p key={x.id} className="text-sm">{x.sku}: {qty(x.qty, x.uom)}</p>)}</div></section> : null}</aside></div>}</>;
}
