import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { CustomerForm } from "@/components/modules/trade/master-forms";
import { Empty, Filters, Pager, Problem, Search, Status, Table, mainBtn, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { can, money, words } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Customers" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const t = await tradeText();
  const q = await searchParams, ctx = await requireTrade("customer", "finance_view", "sell"), add = one(q, "new") === "1" && can(ctx, "customer"), page = pageOf(q), search = one(q, "search");
  if (add) return <><PageHeader density="compact" title={t("New customer")} backHref="/ims/customers" backLabel={t("Customers")} /><section className={panel}><CustomerForm /></section></>;
  const r = await tradeRead("customers", { page, search });
  return <><PageHeader density="compact" title={t("Customers and ledger")} description={t("Your own customers, with what they owe.")} actions={can(ctx, "customer") ? <Link className={mainBtn} href="/ims/customers?new=1">{t("New customer")}</Link> : null} />
    <section className={panel}><Filters path="/ims/customers"><Search value={search} label="Name, phone, GSTIN or city" /></Filters>{!r.ok ? <Problem text={r.error} /> : <>{r.data.rows.length ? <Table caption="Customers" rows={r.data.rows} cols={[{ label: "Customer", cell: x => <Link className="font-bold underline" href={`/ims/customers/${x.id}`}>{x.name}</Link> }, { label: "Phone", cell: x => x.phone ?? "—" }, { label: "City", cell: x => x.city ?? "—" }, { label: "GSTIN", cell: x => x.gstin ?? t("Unregistered") }, { label: "Price class", cell: x => x.price_class ? t(words(x.price_class)) : t("Not set") }, { label: "Due", num: true, cell: x => money(x.outstanding) }, { label: "On account", num: true, cell: x => money(x.on_account) }, { label: "Credit", cell: x => x.credit_blocked ? <Status value="rejected" /> : x.credit_limit ? t("{a}, {b} days", { a: money(x.credit_limit), b: x.credit_days ?? 0 }) : t("None") }]} /> : <Empty>{t("No customer matches.")}</Empty>}<Pager path="/ims/customers" query={q} page={page} size={10} total={r.data.total} /></>}</section></>;
}
