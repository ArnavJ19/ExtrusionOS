import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { LimitsForm } from "@/components/modules/trade/bi/entry-forms";
import { Empty, Filters, Labelled, Pager, Problem, SiteFilter, Table, UUID, field, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { LATE_KINDS, lateLabel } from "@/lib/trade/floor";
import { when } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeSay, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Late work" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const ctx = await requireTrade("view"), t = await tradeText(), say = await tradeSay(), q = await searchParams, page = pageOf(q), site = UUID.test(one(q, "site_id")) ? one(q, "site_id") : "", kind = LATE_KINDS.some(x => x[0] === one(q, "kind")) ? one(q, "kind") : "";
  const r = await tradeRead("late", { page, ...(site ? { site_id: site } : {}), ...(kind ? { kind } : {}) }), counts = r.ok ? r.data.kinds as Record<string, number> : {};
  return <><PageHeader density="compact" title={t("Late work")} description={t("What has waited longer than the limits of this dealer. The managers of a site get this list every morning at 9.")} />
    <div className="space-y-4"><section className={panel}><Filters path="/ims/late"><SiteFilter sites={ctx.sites} value={site} /><Labelled label="Kind"><select className={field} name="kind" defaultValue={kind}><option value="">{t("All")}</option>{LATE_KINDS.map(([k, l]) => <option key={k} value={k}>{t(l)}{counts[k] ? ` (${counts[k]})` : ""}</option>)}</select></Labelled></Filters>
      {!r.ok ? <Problem text={r.error} /> : <>{r.data.rows.length ? <Table caption="Late work" rows={r.data.rows} cols={[{ label: "What", cell: x => <Link className="font-bold underline" href={x.link}>{say(x.title)}</Link> }, { label: "Kind", cell: x => t(lateLabel(x.kind)) }, { label: "Site", cell: x => x.site ?? "—" }, { label: "Since", cell: x => when(x.since) }]} /> : <Empty>{t("Nothing is late.")}</Empty>}<Pager path="/ims/late" query={q} page={page} size={10} total={r.data.total} /></>}</section>
      {r.ok && r.data.limits ? <LimitsForm limits={r.data.limits} /> : null}</div></>;
}
