import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { Evidence } from "@/components/modules/trade/evidence";
import { SettleProblem } from "@/components/modules/trade/floor-forms";
import { Facts, Problem, Status, UUID, panel } from "@/components/modules/trade/parts";
import { problemLabel } from "@/lib/trade/floor";
import { when } from "@/lib/trade/model";
import { openDealer, requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Problem report" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const t = await tradeText(), { id } = await params; if (!UUID.test(id)) notFound(); const ctx = await requireTrade("view"), r = await tradeRead("problem.get", { id });
  if (!r.ok) return <><PageHeader title={t("Problem report")} backHref="/ims/problems" backLabel={t("Problems from the floor")} /><Problem text={r.error} /></>;
  const d = r.data; if (d.unit_id !== ctx.unit.id) redirect(openDealer(d.unit_id, `/ims/problems/${id}`));
  return <><PageHeader density="compact" title={t("Problem {a}", { a: d.problem_no })} description={t(problemLabel(d.kind))} status={<Status value={d.status} />} backHref="/ims/problems" backLabel={t("Problems from the floor")} />
    <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_28rem]"><div className="min-w-0 space-y-4"><section className={panel}><Facts items={[["Bundle", d.lot_id ? <Link key="l" className="underline" href={`/ims/stock/${d.lot_id}`}>{d.lot_code}</Link> : null], ["Goods receipt", d.doc_id ? <Link key="d" className="underline" href={`/ims/documents/${d.doc_id}`}>{d.doc_no}</Link> : null], ["Site", d.site], ["Reported by", d.by], ["When", when(d.at)]]} />{d.note ? <p className="mt-4 whitespace-pre-wrap [overflow-wrap:anywhere]">{d.note}</p> : null}</section>
      {d.status === "resolved" ? <section className={panel}><h2 className="mb-2 font-bold">{t("What was done")}</h2><p className="[overflow-wrap:anywhere]">{d.resolution}</p><p className="mt-1 text-sm text-slate-700">{d.closed_by}, {when(d.closed_at)}</p></section> : d.can_close ? <section className={panel}><h2 className="mb-3 font-bold">{t("Close the report")}</h2><SettleProblem alert={d.alert_id} /></section> : <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">{t("The store manager has this report. Nobody can change it.")}</p>}</div>
      <Evidence kind="problem" id={id} items={d.evidence} /></div></>;
}
