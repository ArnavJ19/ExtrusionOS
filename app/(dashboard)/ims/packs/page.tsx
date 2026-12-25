import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { linkBtn, mainBtn, panel } from "@/components/modules/trade/parts";
import { can } from "@/lib/trade/model";
import { PACKS } from "@/lib/trade/packs";
import { requireTrade, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Combined reports" };
export default async function Page() {
  const ctx = await requireTrade("view"), t = await tradeText(), list = PACKS.filter(p => p.when !== "bundle" && can(ctx, ...p.caps));
  return <><PageHeader density="compact" title={t("Combined reports")} backHref="/ims/reports" backLabel={t("Reports")} description={t("Several reports in one paper, for the day, the week and the month. The figures are those of the single reports.")} />
    <ul className="grid gap-3 lg:grid-cols-2">{list.map(p => <li key={p.id} className={panel}><h2 className="font-bold">{t(p.title)}</h2><p className="mt-1 text-sm text-slate-700">{t(p.about)}</p><p className="mt-3 flex flex-wrap gap-2"><Link className={mainBtn} href={`/ims/packs/${p.id}`} aria-label={`${t("Open")}: ${t(p.title)}`}>{t("Open")}</Link>{can(ctx, "export") ? <a className={linkBtn} href={`/api/ims/packs/${p.id}`} target="_blank" rel="noreferrer" aria-label={`PDF: ${t(p.title)}`}>{t("PDF")}</a> : null}</p></li>)}</ul>
    <p className="mt-4 text-sm text-slate-700">{t("The history of a bundle opens from the page of that bundle.")}</p></>;
}
