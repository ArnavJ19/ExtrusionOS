import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { Ledger } from "@/components/modules/trade/ledger";
import { ReverseEntry, SupplierMoney } from "@/components/modules/trade/supplier-money";
import { Facts, Problem, Table, UUID, one, panel, type Query } from "@/components/modules/trade/parts";
import { day, money } from "@/lib/trade/model";
import { yearStart } from "@/lib/trade/money-pdf";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Supplier ledger" };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Query> }) {
  const t = await tradeText(), { id } = await params; if (!UUID.test(id)) notFound(); const ctx = await requireTrade("finance_view", "cost"), q = await searchParams, from = DATE.test(one(q, "from")) ? one(q, "from") : yearStart(ctx.today), to = DATE.test(one(q, "to")) ? one(q, "to") : ctx.today;
  const [r, whole] = await Promise.all([tradeRead("supplier.ledger", { id, from, to }), tradeRead("supplier.ledger", { id })]);
  if (!r.ok) return <><PageHeader title={t("Supplier ledger")} backHref="/ims/suppliers" backLabel={t("Suppliers")} /><Problem text={r.error} /></>;
  const d = r.data, waiting = [...d.unbilled.map((x: any) => ({ ...x, what: "Bill" })), ...d.uncredited.map((x: any) => ({ ...x, what: "Credit from the supplier" }))];
  return <><PageHeader density="compact" title={d.party.name} description={t("What this supplier billed, was paid and credited.")} backHref="/ims/suppliers" backLabel={t("Suppliers")} /><div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_26rem]"><div className="min-w-0 space-y-4">
    <section className={panel}><Facts items={[["Balance today", whole.ok ? money(whole.data.closing) : "—"], ["Phone", d.party.phone], ["GSTIN", d.party.gstin], ["Address", d.party.address]]} /></section>
    {waiting.length ? <section className="rounded-3xl border border-amber-300 bg-amber-50 p-4 sm:p-5"><h2 className="font-bold">{t("Not in the ledger yet")}</h2><p className="mb-3 mt-1 text-sm">{t("Goods without a bill and returns without a credit. The balance is right only when they are recorded.")}</p><Table caption="Not in the ledger yet" rows={waiting} cols={[{ label: "Document", cell: x => <Link className="font-bold underline" href={`/ims/documents/${x.id}`}>{x.number}</Link> }, { label: "Date", cell: x => day(x.day) }, { label: "Waiting for", cell: x => t(x.what) }, { label: "Reference", cell: x => x.reference ?? "—" }, { label: "Value without GST", num: true, cell: x => money(x.value) }]} /></section> : null}
    <Ledger kind="supplier" d={d} path={`/ims/suppliers/${id}`} today={ctx.today} extra={x => d.can_record && x.kind !== "reversal" && !x.reversed ? <ReverseEntry id={x.id} /> : null} /></div>
    <aside className="space-y-3">{d.can_record ? <SupplierMoney id={id} unbilled={d.unbilled} uncredited={d.uncredited} opened={whole.ok && whole.data.entries.some((x: any) => x.kind === "opening" && !x.reversed)} /> : <p className="text-sm">{t("Only finance records bills and payments.")}</p>}</aside></div></>;
}
