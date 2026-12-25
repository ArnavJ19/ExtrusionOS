import { PageHeader } from "@/components/layout/page-header";
import { PutAway } from "@/components/modules/trade/move-forms";
import { Empty, Filters, Problem, SiteFilter, one, panel, type Query } from "@/components/modules/trade/parts";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Put on racks" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const t = await tradeText(), q = await searchParams, ctx = await requireTrade("move"), site = ctx.sites.some(s => s.id === one(q, "site_id")) ? one(q, "site_id") : "", at = site ? { site_id: site } : {};
  const [r, places] = await Promise.all([tradeRead("stock", { group: "lot", status: "putaway", size: 10, ...at }), tradeRead("locations", at)]);
  return <><PageHeader density="compact" title={t("Put on racks")} description={t("Bundles without a rack, ten at a time. The plan keeps a section together and never fills a rack beyond its limit.")} />
    <section className={panel}>{ctx.sites.length > 1 ? <Filters path="/ims/putaway"><SiteFilter sites={ctx.sites} value={site} /></Filters> : null}{!r.ok || !places.ok ? <Problem text={!r.ok ? r.error : !places.ok ? places.error : ""} /> : <PutAway key={site} rows={r.data.rows} places={places.data.rows} total={r.data.total} none={<Empty>{t("Every bundle is on a rack.")}</Empty>} />}</section></>;
}
