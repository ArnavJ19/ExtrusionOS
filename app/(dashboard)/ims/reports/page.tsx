import { PageHeader } from "@/components/layout/page-header";
import { BiCentre } from "@/components/modules/trade/bi/centre";
import { one, type Query } from "@/components/modules/trade/parts";
import { requireTrade, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Reports" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams, ctx = await requireTrade("view"), t = await tradeText();
  return <><PageHeader density="compact" title={t("Reports and documents")} description={t("Each report opens on screen with PDF, Excel, CSV and print, from the live records.")} /><BiCentre ctx={ctx} area={one(q, "area")} /></>;
}
