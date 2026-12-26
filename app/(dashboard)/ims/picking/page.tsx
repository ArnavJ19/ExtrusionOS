import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Empty, Problem, Status, linkBtn, panel } from "@/components/modules/trade/parts";
import { day, length, qty } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Picking list" };
/** Orders with reserved bundles still on the rack, soonest first. */
export default async function Page() {
  const t = await tradeText();
  await requireTrade("pick", "order");
  const lists = await Promise.all(["confirmed", "partly_fulfilled"].map(status => tradeRead("docs", { doc_type: "order", status, size: 25, sort: "due" }))), bad = lists.find(l => !l.ok), rows = lists.flatMap(l => l.ok ? l.data.rows : []);
  const docs = (await Promise.all(rows.map((r: any) => tradeRead("doc.get", { id: r.id })))).flatMap(r => r.ok ? [r.data] : []).map(d => ({ ...d, todo: d.reservations.filter((x: any) => x.status === "active") })).filter(d => d.todo.length);
  return <><PageHeader density="compact" title={t("Picking list")} description={t("Open an order to scan and pick its bundles.")} />{bad && !bad.ok ? <Problem text={bad.error} /> : docs.length ? <div className="grid gap-4 lg:grid-cols-2">{docs.map(d => <section key={d.id} className={panel}><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h2 className="font-bold">{d.doc_no} <span className="font-normal">{d.party_name}</span></h2><Status value={d.status} /></div><p className="mb-2 text-sm">{d.site}{d.due_at ? t(", due {a}", { a: day(d.due_at) }) : ""}</p><ul className="divide-y divide-slate-100 text-sm">{d.todo.map((x: any) => <li key={x.id} className="flex justify-between gap-3 py-2"><span><b>{x.location ?? t("No rack")}</b> · {x.lot_code} · {x.sku}, {length(x.length_mm)}</span><b>{qty(x.qty)}</b></li>)}</ul><p className="mt-3 flex flex-wrap gap-2"><Link className={linkBtn} href={`/ims/documents/${d.id}`}>{t("Pick")}</Link><a className={linkBtn} target="_blank" rel="noreferrer" href={`/api/ims/document/${d.id}?list=picking`}>{t("Print")}</a></p></section>)}</div> : <Empty>{t("Nothing is waiting to be picked.")}</Empty>}{rows.length >= 25 ? <p className="mt-3 text-sm">{t("The 25 most urgent orders of each status are shown.")} <Link className="font-bold underline" href="/ims/documents?type=order&view=all">{t("See every order")}</Link></p> : null}</>;
}
