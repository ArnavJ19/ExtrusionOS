import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Empty, Facts, Filters, Labelled, Pager, Problem, Search, Table, UUID, field, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { day, money, qty, words } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";

export const metadata = { title: "Earlier system records" };
/** The old inventory system's history, kept as it was. Nothing here changes stock or money. */
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const t = await tradeText();
  await requireTrade("view"); const q = await searchParams, id = UUID.test(one(q, "id")) ? one(q, "id") : "", page = pageOf(q), type = one(q, "type").slice(0, 40), search = one(q, "search"), r = await tradeRead("legacy", id ? { id } : { page, search, ...(type ? { type } : {}) });
  if (!r.ok || (id && !r.data)) return <><PageHeader title={t("Earlier system records")} backHref="/ims/history" backLabel={t("All records")} /><Problem text={r.ok ? "That record is not here." : r.error} /></>;
  const d = r.data;
  if (id) return <><PageHeader density="compact" title={`${t(words(d.type))} ${d.doc_no ?? ""}`} backHref="/ims/history" backLabel={t("All records")} /><section className={panel}><Facts items={[["Date", day(d.day)], ["Party", d.party]]} />{d.source ? <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">{Object.entries(d.source).map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-xs text-slate-600">{t(words(k))}</dt><dd className="[overflow-wrap:anywhere]">{v === null || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v)}</dd></div>)}</dl> : <p className="mt-3 text-sm">{t("The full record needs an audit or finance role.")}</p>}</section></>;
  return <><PageHeader density="compact" title={t("Earlier system records")} description={t("History brought over from the earlier inventory system. Read only, and not part of today's stock ledger.")} /><section className={panel}><Filters path="/ims/history"><Search value={search} label="Number or party" /><Labelled label="Kind"><select className={field} name="type" defaultValue={type}><option value="">{t("All")}</option>{Object.entries(d.types as Record<string, number>).sort().map(([k, n]) => <option key={k} value={k}>{t(words(k))} ({n})</option>)}</select></Labelled></Filters>
    {d.rows.length ? <Table caption="Earlier records" rows={d.rows} cols={[{ label: "Record", cell: x => <Link className="font-bold underline" href={`/ims/history?id=${x.id}`}>{x.doc_no ?? t(words(x.type))}</Link> }, { label: "Kind", cell: x => t(words(x.type)) }, { label: "Date", cell: x => day(x.day) }, { label: "Party", cell: x => x.party ?? "—" }, { label: "Pieces", num: true, cell: x => qty(x.qty) }, { label: "kg", num: true, cell: x => qty(x.kg) }, { label: "Amount", num: true, cell: x => money(x.amount) }]} /> : <Empty>{t("No earlier record. They appear after the data migration.")}</Empty>}<Pager path="/ims/history" query={q} page={page} size={10} total={d.total} /></section></>;
}
