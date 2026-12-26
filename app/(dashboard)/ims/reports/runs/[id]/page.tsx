import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { Problem } from "@/components/modules/trade/parts";
import { findBi } from "@/lib/trade/bi/registry";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Report" };
/** Opens a scheduled report for its fixed period, under the reader's own rights. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) { await requireTrade("view"); const t = await tradeText(), r = await tradeRead("bi.run", { id: (await params).id }), rep = r.ok ? findBi(r.data.report) : null; if (r.ok && rep) redirect(`/ims/reports/${rep.id}?${new URLSearchParams({ period: "custom", from: r.data.from, to: r.data.to, ...Object.fromEntries(Object.entries(r.data.params ?? {}).filter(([k, v]) => ["site_id", "account", "f", "compare", "group"].includes(k) && typeof v === "string") as [string, string][]) })}`); return <><PageHeader density="compact" title={t("Report")} backHref="/ims/reports/schedules" backLabel={t("Scheduled reports")} /><Problem text={r.ok ? "That report no longer exists." : r.error} /></>; }
