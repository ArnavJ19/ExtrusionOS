import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { BiChart } from "@/components/modules/trade/bi/charts";
import { PackTable } from "@/components/modules/trade/pack-table";
import { Filters, Labelled, Problem, SiteFilter, field, linkBtn, mainBtn, panel, type Query } from "@/components/modules/trade/parts";
import { reader } from "@/lib/trade/bi/server";
import { can, when } from "@/lib/trade/model";
import { cardValue, packPeriod } from "@/lib/trade/pack-words";
import { findPack, packChoices, packQuery, runPack } from "@/lib/trade/packs";
import { requireTrade, tradeLanguage, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Combined report" };
const TONE = { good: "border-l-emerald-700", warn: "border-l-amber-600", bad: "border-l-rose-700" };
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Query> }) {
  const pack = findPack((await params).id); if (!pack) notFound(); const ctx = await requireTrade(...pack.caps), t = await tradeText(), lang = await tradeLanguage(), c = packChoices(pack, await searchParams, ctx.today); if (pack.when === "bundle" && !c.id) notFound();
  const r = await runPack(pack, c, reader(ctx.unit.id)), path = `/ims/packs/${pack.id}`, file = (more?: Record<string, string>) => `/api/ims/packs/${pack.id}?${packQuery(pack, c, more)}`;
  return <><PageHeader density="compact" title={t(pack.title)} backHref={pack.when === "bundle" ? `/ims/stock/${c.id}` : "/ims/packs"} backLabel={t(pack.when === "bundle" ? "Bundle" : "Combined reports")} description={[packPeriod(pack, c, t), r.ok ? r.site : null, r.ok ? t("As of {a}", { a: when(r.as_of) }) : null].filter(Boolean).join(" · ")} actions={r.ok && can(ctx, "export") ? <span className="flex flex-wrap gap-2 print:hidden"><a className={mainBtn} href={file()} target="_blank" rel="noreferrer">{t("Open PDF")}</a>{lang === "hi" ? <a className={linkBtn} href={file({ lang: "en" })} target="_blank" rel="noreferrer">{t("PDF in English")}</a> : null}</span> : null} />
    {pack.when === "bundle" || (pack.when === "now" && ctx.sites.length < 2) ? null : <Filters path={path}>{pack.when === "period" ? <><Labelled label="From"><input className={field} type="date" name="from" defaultValue={c.from} max={ctx.today} required /></Labelled><Labelled label="To"><input className={field} type="date" name="to" defaultValue={c.to} max={ctx.today} required /></Labelled></> : pack.when === "now" ? null : <Labelled label="Day"><input className={field} type="date" name="day" defaultValue={c.to} max={ctx.today} required /></Labelled>}{pack.when === "moment" ? <Labelled label="Time, if not the end of the day"><input className={field} type="time" name="time" defaultValue={c.time ?? ""} /></Labelled> : null}<SiteFilter sites={ctx.sites} value={c.site_id ?? ""} /></Filters>}
    {!r.ok ? <Problem text={r.error} /> : <div className="space-y-4">{r.blocks.map((b, i) => <section key={i} className={panel}>{b.title ? <h2 className="mb-3 font-bold">{b.href ? <Link className="hover:underline" href={b.href}>{t(b.title)}</Link> : t(b.title)}</h2> : null}
      {b.cards ? <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">{b.cards.map(x => <div key={x.label} className={`min-w-0 rounded-xl border border-l-4 border-slate-200 p-3 ${x.tone ? TONE[x.tone] : "border-l-slate-500"}`}><dt className="text-xs font-semibold text-slate-600">{t(x.label)}</dt><dd className="text-lg font-bold tabular-nums text-slate-950 [overflow-wrap:anywhere]">{cardValue(x, t)}</dd>{x.sub ? <dd className="text-xs text-slate-600">{t(x.sub, x.vars)}</dd> : null}</div>)}</dl> : null}
      {b.charts?.length ? <div className="mt-4 grid min-w-0 gap-4 lg:grid-cols-2">{b.charts.map(x => <BiChart key={x.title} title={x.title} type={x.type} rows={x.data} x="label" y={["value"]} labels={[x.title]} kind={x.kind} />)}</div> : null}
      {b.columns ? <PackTable title={b.title ?? pack.title} block={b} /> : null}{b.note ? <p className="mt-2 text-xs text-slate-600">{t(b.note, b.vars)}</p> : null}</section>)}</div>}</>;
}
