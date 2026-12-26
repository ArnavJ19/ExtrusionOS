import { EntryPage } from "@/components/modules/trade/simple";
import { CountPlans } from "@/components/modules/trade/plans";
import { CountForm } from "@/components/modules/trade/stock-forms";
import { can } from "@/lib/trade/model";
import { requireTrade, tradeRead } from "@/lib/trade/server";
export const metadata = { title: "New count" };
export default async function Page() { const ctx = await requireTrade("count"), plans = await tradeRead("count.plans"); return <EntryPage title="Start a stock count" description="Racks in a location or full count are frozen until it closes." back="/ims/documents?type=count" backLabel="Stock counts"><div className="space-y-4"><CountForm categories={plans.ok ? plans.data.categories : []} />{plans.ok ? <CountPlans rows={plans.data.rows} edit={can(ctx, "count_approve")} /> : null}</div></EntryPage>; }
