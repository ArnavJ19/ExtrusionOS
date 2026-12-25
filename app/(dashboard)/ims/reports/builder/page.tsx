import { PageHeader } from "@/components/layout/page-header";
import { BuilderForm } from "@/components/modules/trade/bi/builder";
import { BiReportPage } from "@/components/modules/trade/bi/report-page";
import { Problem, one, type Query } from "@/components/modules/trade/parts";
import { customReport, decodeDefinition, encodeDefinition, readDefinition } from "@/lib/trade/bi/custom";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Report builder" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams; await requireTrade("view"); const t = await tradeText(), d = one(q, "d"), [cat, saved] = await Promise.all([tradeRead("bi.catalogue"), /^[0-9a-f-]{36}$/i.test(d) ? tradeRead("bi.saved") : null]);
  const kept = saved?.ok ? saved.data.saved.find((x: { id: string }) => x.id === d) : null, def = kept ? readDefinition({ ...kept.definition, title: kept.name }) : d ? decodeDefinition(d) : one(q, "ds") ? readDefinition({ ds: one(q, "ds"), dims: one(q, "dims"), metrics: one(q, "metrics"), chart: one(q, "chart"), title: one(q, "title"), sort: one(q, "sort") }) : null;
  return <>{def ? <BiReportPage report={customReport(def)} query={q} custom={encodeDefinition(def)} /> : <PageHeader density="compact" title={t("Report builder")} backHref="/ims/reports" backLabel={t("Reports")} description={t("Choose the data and the columns. Your rights apply to every report you build.")} />}<div className="mt-4">{cat.ok ? <BuilderForm key={d || "new"} catalogue={cat.data} initial={def} savedId={kept?.mine ? kept.id : null} /> : <Problem text={cat.error} />}</div></>;
}
