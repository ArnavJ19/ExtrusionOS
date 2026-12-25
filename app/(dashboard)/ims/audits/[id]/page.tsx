import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { AuditTotals, ResultMark } from "@/components/modules/trade/floor-forms";
import { Empty, Pager, Problem, Status, Table, UUID, mainBtn, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { can, when } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Rack audit" };
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Query> }) {
  const t = await tradeText(), { id } = await params, q = await searchParams, page = pageOf(q); if (!UUID.test(id)) notFound(); const ctx = await requireTrade("labels", "audit"), r = await tradeRead("audit.get", { id }), only = ["missing", "misplaced", "unknown", "found"].includes(one(q, "result")) ? one(q, "result") : "";
  if (!r.ok) return <><PageHeader title={t("Rack audit")} backHref="/ims/audits" backLabel={t("Rack audits")} /><Problem text={r.error} /></>;
  const a = r.data, lines = a.lines.filter((l: any) => !only || l.result === only);
  return <><PageHeader density="compact" title={t("Audit {a}", { a: a.audit_no })} description={t("Rack {a}, {b}", { a: a.location, b: a.site })} backHref="/ims/audits" backLabel={t("Rack audits")} actions={can(ctx, "labels") ? <Link className={mainBtn} href={`/ims/audits/new?rack=${a.location_id}`}>{t("Audit it again")}</Link> : null} />
    <div className="space-y-4"><section className={panel}><AuditTotals a={a} /><p className="mt-3 text-sm">{t("By {a}, {b}. The audit changed no stock.", { a: a.by, b: when(a.at) })}</p></section>
      <section className={panel}>{lines.length ? <Table caption="Labels of this audit" rows={lines.slice((page - 1) * 10, page * 10)} cols={[{ label: "Bundle", cell: x => x.lot_id ? <Link className="font-bold underline" href={`/ims/stock/${x.lot_id}`}>{x.code}</Link> : <b>{x.code}</b> }, { label: "Result", cell: x => <ResultMark value={x.result} /> }, { label: "In the system at", cell: x => x.lot_id ? <>{x.location ?? t("No rack")}<span className="block text-xs text-slate-600">{x.site}</span></> : "—" }, { label: "Bundle status", cell: x => x.status ? <Status value={x.status} /> : "—" }, { label: "Search task", cell: x => x.task ? <Link className="underline" href="/ims/alerts">{t(x.task === "resolved" ? "Closed" : x.task === "acknowledged" ? "Someone is on it" : "Not started")}</Link> : "—" }]} /> : <Empty>{t("This rack held nothing, and nothing was expected.")}</Empty>}<Pager path={`/ims/audits/${id}`} query={q} page={page} size={10} total={lines.length} /></section></div></>;
}
