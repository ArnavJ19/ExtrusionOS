import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { VendorForm } from "@/components/modules/trade/dealer-forms";
import { Fold } from "@/components/modules/trade/kit";
import { Empty, Filters, Problem, Search, one, panel, type Query } from "@/components/modules/trade/parts";
import { can } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Suppliers" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const t = await tradeText();
  const q = await searchParams, ctx = await requireTrade("supplier", "procure", "finance_view", "cost"), search = one(q, "search"), r = await tradeRead("vendors", { search }), edit = can(ctx, "supplier", "procure"), books = can(ctx, "finance_view", "cost");
  return <><PageHeader density="compact" title={t("Suppliers")} description={t("Your own suppliers. Omalco Extrusion is always one of them.")} />{edit ? <div className="mb-4"><Fold title="Add a supplier"><VendorForm /></Fold></div> : null}<section className={panel}><Filters path="/ims/suppliers"><Search value={search} label="Name, city or GSTIN" /></Filters>{!r.ok ? <Problem text={r.error} /> : r.data.rows.length ? <div className="space-y-2">{r.data.rows.map((v: any) => <Fold key={v.id} title={[v.name, v.city, v.phone].filter(Boolean).join(" · ")}>{books ? <Link className="mb-3 inline-flex min-h-11 items-center font-bold underline" href={`/ims/suppliers/${v.id}`}>{t("Ledger, bills and payments")}</Link> : null}{edit && !v.omalco ? <VendorForm v={v} /> : <p className="text-sm">{v.omalco ? t("The manufacturer. Ask it for material under Omalco requests.") : v.gstin}</p>}</Fold>)}</div> : <Empty>{t("No supplier matches.")}</Empty>}</section></>;
}
