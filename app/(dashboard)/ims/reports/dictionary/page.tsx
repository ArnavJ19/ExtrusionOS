import { PageHeader } from "@/components/layout/page-header";
import { Problem, panel } from "@/components/modules/trade/parts";
import { METRICS } from "@/lib/trade/bi/metrics";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Metric dictionary" };
export default async function Page() {
  await requireTrade("view"); const t = await tradeText(), cat = await tradeRead("bi.catalogue");
  return <><PageHeader density="compact" title={t("Metric dictionary")} backHref="/ims/reports" backLabel={t("Reports")} description={t("One meaning and one formula for each figure, the same in every report, dashboard and file.")} /><div className="space-y-4"><section className={panel}><ul className="divide-y divide-slate-100">{METRICS.map(m => <li key={m.id} className="grid gap-1 py-3 text-sm sm:grid-cols-[14rem_1fr]"><div><b>{t(m.name)}</b><span className="block text-xs text-slate-600">{m.unit}</span></div><div><p>{t(m.meaning)}</p><p className="mt-1 text-slate-700" lang="en">{m.formula}</p><p className="mt-1 text-xs text-slate-600" lang="en">{m.dates}. {m.returns}. {m.needs ? `Needs: ${m.needs}. ` : ""}Source: {m.source}.</p></div></li>)}</ul></section>
    {cat.ok ? cat.data.map((d: { dataset: string; label: string; fields: { k: string; label: string; role: string; expr: string | null }[] }) => <details key={d.dataset} className="rounded-3xl border border-slate-200 bg-white"><summary className="min-h-12 cursor-pointer px-5 py-3 text-sm font-bold">{t(d.label)}</summary><ul className="border-t border-slate-200 p-4 text-sm">{d.fields.filter(f => f.role === "metric").map(f => <li key={f.k} className="grid gap-1 border-b border-slate-100 py-2 last:border-0 sm:grid-cols-[14rem_1fr]"><b>{t(f.label)}</b>{f.expr ? <code className="text-xs text-slate-700 [overflow-wrap:anywhere]" lang="en">{f.expr}</code> : null}</li>)}</ul></details>) : <Problem text={cat.error} />}</div></>;
}
