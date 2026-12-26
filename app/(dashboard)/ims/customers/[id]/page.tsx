import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { Ledger } from "@/components/modules/trade/ledger";
import { Fold } from "@/components/modules/trade/kit";
import { CreditForm, CustomerForm, CustomerMoney, PriceClassForm } from "@/components/modules/trade/master-forms";
import { ConsentForm } from "@/components/modules/trade/service-forms";
import { Facts, Problem, UUID, one, panel, type Query } from "@/components/modules/trade/parts";
import { can, money, words } from "@/lib/trade/model";
import { yearStart } from "@/lib/trade/money-pdf";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Customer ledger" };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Query> }) {
  const t = await tradeText();
  const { id } = await params; if (!UUID.test(id)) notFound(); const ctx = await requireTrade("customer", "finance_view", "sell", "payment"), r = await tradeRead("customer.ledger", { id });
  if (!r.ok) return <><PageHeader title={t("Customer")} backHref="/ims/customers" backLabel={t("Customers")} /><Problem text={r.error} /></>;
  const d = r.data, q = await searchParams, book = await tradeRead("customer.statement", { id, from: DATE.test(one(q, "from")) ? one(q, "from") : yearStart(ctx.today), to: DATE.test(one(q, "to")) ? one(q, "to") : ctx.today });
  const agreed = can(ctx, "customer") ? await tradeRead("customer.consent", { id }) : null;
  const found = can(ctx, "customer") ? await tradeRead("customers", { all: true, search: d.customer.phone ?? d.customer.name, size: 100 }) : null, full = found?.ok ? found.data.rows.find((x: any) => x.id === id) : null;
  return <><PageHeader density="compact" title={d.customer.name} backHref="/ims/customers" backLabel={t("Customers")} /><div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]"><div className="min-w-0 space-y-4"><section className={panel}><Facts items={[["Due", money(d.outstanding)], ["On account", money(d.on_account)], ["Phone", d.customer.phone], ["GSTIN", d.customer.gstin ?? t("Unregistered")], ["Address", d.customer.address], ["Price class", t(words(d.terms?.price_class))], ["Credit", d.terms?.credit_blocked ? t("Stopped") : d.terms?.credit_limit ? t("{a} for {b} days", { a: money(d.terms.credit_limit), b: d.terms.credit_days ?? 0 }) : t("None")]]} /></section>
      {book.ok ? <Ledger kind="customer" d={book.data} path={`/ims/customers/${id}`} today={ctx.today} /> : <Problem text={book.error} />}</div>
    <aside className="space-y-3"><CustomerMoney id={id} onAccount={Number(d.on_account)} />{agreed?.ok ? <Fold title="WhatsApp messages"><ConsentForm key={String(agreed.data.ok)} id={id} state={agreed.data} /></Fold> : null}{can(ctx, "price") ? <Fold title="Price class"><PriceClassForm id={id} terms={d.terms} /></Fold> : null}{can(ctx, "credit_approve") ? <Fold title="Credit"><CreditForm id={id} terms={d.terms} /></Fold> : null}{full ? <Fold title="Edit the customer"><CustomerForm customer={full} /></Fold> : null}</aside></div></>;
}
