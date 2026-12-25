import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { LimitsForm, PlanForm, PriceForm, TargetForm, TransporterForm } from "@/components/modules/trade/bi/entry-forms";
import { PlainTable } from "@/components/modules/trade/bi/server-parts";
import { Empty, Problem, linkBtn, panel } from "@/components/modules/trade/parts";
import { MODELS } from "@/lib/trade/bi/models";
import { batch } from "@/lib/trade/bi/run";
import { biLimits, reader } from "@/lib/trade/bi/server";
import { can } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Planning" };
export default async function Page() {
  const ctx = await requireTrade("procure", "replenish", "cost", "price"), t = await tradeText(), input = { today: ctx.today, limits: await biLimits() }, buy = can(ctx, "procure", "replenish", "cost"), [r, limits, saved, books] = await Promise.all([buy ? batch(reader(), { d: { key: "demand" } }) : null, tradeRead("limits"), tradeRead("bi.saved"), can(ctx, "finance_view") ? tradeRead("books") : null]), m = r?.ok && !r.got.d.error ? MODELS.replenish.run([r.got.d], input) : null, cols = MODELS.replenish.columns.filter(c => ["sku", "supplier", "urgency", "free", "incoming", "daily", "cover_days", "runs_out", "order", "uom", "investment", "certainty", "reason"].includes(c.k) && (c.k !== "investment" || can(ctx, "cost")));
  return <><PageHeader density="compact" title={t("Planning")} description={t("What to order, from the demand forecast. Nothing is ordered by itself.")} actions={<span className="flex flex-wrap gap-2">{buy ? <><Link className={linkBtn} href="/ims/reports/procurement-forecast">{t("Forecast")}</Link>{can(ctx, "procure") ? <Link className={linkBtn} href="/ims/procurement/new?type=requisition">{t("New requisition")}</Link> : null}{can(ctx, "replenish") ? <Link className={linkBtn} href="/ims/procurement/new?type=replenishment">{t("Request from Omalco")}</Link> : null}</> : null}</span>} /><div className="space-y-4">{buy ? <section className={panel}><h2 className="mb-3 font-bold">{t("Recommended orders")}</h2>{r && !r.ok ? <Problem text={r.error} /> : r?.ok && r.got.d.error ? <Problem text={r.got.d.error} /> : m?.rows.length ? <><PlainTable columns={cols} rows={m.rows} caption="Recommended orders" /><ul className="mt-3 list-disc pl-5 text-xs text-slate-600">{m.notes?.map(x => <li key={x}>{t(x)}</li>)}</ul></> : <Empty>{t("Nothing needs to be ordered now.")}</Empty>}</section> : null}{can(ctx, "procure_approve", "master") ? <PlanForm /> : null}{can(ctx, "price", "procure") ? <PriceForm /> : null}{can(ctx, "price_approve", "credit_approve") ? <TargetForm people={saved.ok ? saved.data.people : []} accounts={books?.ok ? books.data.accounts : []} /> : null}{can(ctx, "dispatch", "supplier") ? <TransporterForm /> : null}{can(ctx, "credit_approve") && limits.ok ? <LimitsForm limits={limits.data} /> : null}</div></>;
}
