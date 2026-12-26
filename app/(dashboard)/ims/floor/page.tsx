import { PageHeader } from "@/components/layout/page-header";
import { FloorHome } from "@/components/modules/trade/floor-home";
import { Problem } from "@/components/modules/trade/parts";
import { floorJobs } from "@/lib/trade/floor";
import { can } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Floor mode" };
export default async function Page() {
  const ctx = await requireTrade("view"), t = await tradeText(), r = await tradeRead("floor.jobs", {});
  return <><PageHeader density="compact" title={t("Floor mode")} description={t("Only the jobs you do, with what is waiting.")} />{r.ok ? null : <Problem text={r.error} />}<FloorHome jobs={floorJobs((...caps) => can(ctx, ...caps), r.ok ? r.data : {})} /></>;
}
