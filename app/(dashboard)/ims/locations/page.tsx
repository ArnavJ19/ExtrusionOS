import { PageHeader } from "@/components/layout/page-header";
import { Empty, Problem, panel } from "@/components/modules/trade/parts";
import { LocationForms, RackMap } from "@/components/modules/trade/settings-forms";
import { can } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Racks and bins" };
export default async function Page() {
  const t = await tradeText();
  const ctx = await requireTrade("view"), r = await tradeRead("locations");
  return <><PageHeader density="compact" title={t("Racks and bins")} description={t("Choose a bin to see what is in it. Blue holds stock, amber is full, red is on hold or being counted.")} />{!r.ok ? <Problem text={r.error} /> : <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]"><section className={panel}>{r.data.rows.length ? <RackMap rows={r.data.rows} /> : <Empty>{t("No rack is set up yet.")}</Empty>}</section>{can(ctx, "receipt_approve") ? <aside><LocationForms rows={r.data.rows} /></aside> : null}</div>}</>;
}
