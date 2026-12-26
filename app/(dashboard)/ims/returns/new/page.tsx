import Link from "next/link";
import { EntryPage } from "@/components/modules/trade/simple";
import { Empty, Filters, Problem, Search, Table, UUID, one, panel, type Query } from "@/components/modules/trade/parts";
import { ReturnForm } from "@/components/modules/trade/stock-forms";
import { day, money } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Customer return" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const t = await tradeText();
  await requireTrade("return"); const q = await searchParams, id = one(q, "invoice"), search = one(q, "search");
  const r = UUID.test(id) ? await tradeRead("doc.get", { id }) : await tradeRead("docs", { doc_type: "invoice", status: "posted", search, size: 10 });
  return <EntryPage title="Customer return" description="Every return is matched with its original bill and waits in quarantine until another person inspects it." back="/ims/documents?type=customer_return" backLabel="Customer returns">{!r.ok ? <Problem text={r.error} /> : UUID.test(id) ? <ReturnForm invoice={r.data} /> : <section className={panel}><Filters path="/ims/returns/new"><Search value={search} label="Invoice, customer or phone" /></Filters>{r.data.rows.length ? <Table caption="Invoices" rows={r.data.rows.filter((x: any) => x.source_kind !== "debit_note")} cols={[{ label: "Invoice", cell: x => <Link className="font-bold underline" href={`/ims/returns/new?invoice=${x.id}`}>{x.doc_no}</Link> }, { label: "Customer", cell: x => x.party }, { label: "Date", cell: x => day(x.day) }, { label: "Total", num: true, cell: x => money(x.total) }]} /> : <Empty>{t("No invoice matches.")}</Empty>}</section>}</EntryPage>;
}
