import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Empty, Filters, Labelled, Pager, Problem, Search, SiteFilter, Table, UUID, field, mainBtn, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { can, qty, when } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Rack audits" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const t = await tradeText(), ctx = await requireTrade("labels", "audit"), q = await searchParams, page = pageOf(q), search = one(q, "search"), site = UUID.test(one(q, "site_id")) ? one(q, "site_id") : "", status = ["clean", "odd"].includes(one(q, "status")) ? one(q, "status") : "";
  const r = await tradeRead("audits", { page, search, ...(site ? { site_id: site } : {}), ...(status ? { status } : {}) });
  return <><PageHeader density="compact" title={t("Rack audits")} description={t("Each audit compares the labels on a rack with the system. It is kept as it was taken and never changes stock.")} actions={can(ctx, "labels") ? <Link className={mainBtn} href="/ims/audits/new">{t("Audit a rack")}</Link> : null} />
    <section className={panel}><Filters path="/ims/audits"><Search value={search} label="Audit, rack or person" /><SiteFilter sites={ctx.sites} value={site} /><Labelled label="Result"><select className={field} name="status" defaultValue={status}><option value="">{t("All")}</option><option value="odd">{t("With differences")}</option><option value="clean">{t("Everything in place")}</option></select></Labelled></Filters>
      {!r.ok ? <Problem text={r.error} /> : <>{r.data.rows.length ? <Table caption="Rack audits" rows={r.data.rows} cols={[{ label: "Audit", cell: x => <Link className="font-bold underline" href={`/ims/audits/${x.id}`}>{x.audit_no}</Link> }, { label: "Rack", cell: x => <>{x.location}<span className="block text-xs text-slate-600">{x.site}</span></> }, { label: "Found", num: true, cell: x => t("{a} of {b}", { a: qty(x.found), b: qty(x.expected) }) }, { label: "Missing", num: true, cell: x => qty(x.missing) }, { label: "Misplaced", num: true, cell: x => qty(x.misplaced) }, { label: "Unknown code", num: true, cell: x => qty(x.unknown) }, { label: "By", cell: x => <>{x.by}<span className="block text-xs text-slate-600">{when(x.at)}</span></> }]} /> : <Empty>{t("No audit matches.")}</Empty>}<Pager path="/ims/audits" query={q} page={page} size={10} total={r.data.total} /></>}</section></>;
}
