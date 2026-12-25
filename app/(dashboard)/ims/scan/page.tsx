import { PageHeader } from "@/components/layout/page-header";
import { ScanDesk } from "@/components/modules/trade/lot-forms";
import { requireTrade, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Scan" };
export default async function Page() {
  const t = await tradeText(); await requireTrade("view"); return <><PageHeader density="compact" title={t("Scan")} description={t("Bundle, rack or document. Old labels from the earlier system also work after migration.")} /><ScanDesk /></>; }
