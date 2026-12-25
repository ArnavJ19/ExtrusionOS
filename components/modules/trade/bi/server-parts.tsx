import Link from "next/link";
import type { ReactNode } from "react";
import { Labelled, SiteFilter, field, linkBtn, panel } from "@/components/modules/trade/parts";
import { PERIODS, type Column, type Row } from "@/lib/trade/bi/types";
import { PERIOD_LABELS } from "@/lib/trade/bi/periods";
import { entityLink, encodeFilter, writeChoices, type Choices } from "@/lib/trade/bi/address";
import { cellClass, isNumber, show } from "@/lib/trade/bi/format";
import { words } from "@/lib/trade/model";
import { tradeText, tradeSay } from "@/lib/trade/server";

/** Period, site and up to two own conditions. A plain form: the address holds every choice. */
export async function BiFilters({ path, c, sites, fields, today, children, simple }: { path: string; c: Choices; sites: { id: string; name: string }[]; fields?: Column[]; today: string; children?: ReactNode; simple?: boolean }) {
  const t = await tradeText(), rest = writeChoices({ ...c, period: undefined as never, from: undefined, to: undefined, site_id: undefined, filters: [], page: 1 });
  return <form action={path} className="mb-4 print:hidden"><div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-6">{[...rest].map(([k, v]) => <input key={k + v} type="hidden" name={k} value={v} />)}{c.filters.map(f => <input key={encodeFilter(f)} type="hidden" name="f" value={encodeFilter(f)} />)}
    <Labelled label="Period"><select className={field} name="period" defaultValue={c.period}>{PERIODS.map(p => <option key={p} value={p}>{t(PERIOD_LABELS[p])}</option>)}</select></Labelled><Labelled label="Own dates from"><input className={field} type="date" name="from" defaultValue={c.period === "custom" ? c.from : ""} max={today} /></Labelled><Labelled label="To"><input className={field} type="date" name="to" defaultValue={c.period === "custom" ? c.to : ""} max={today} /></Labelled><SiteFilter sites={sites} value={c.site_id ?? ""} />
    {fields?.length && !simple ? <><Labelled label="Where"><select className={field} name="ff1" defaultValue=""><option value="">{t("Any column")}</option>{fields.filter(x => x.kind !== "id").map(x => <option key={x.k} value={x.k}>{t(x.label)}</option>)}</select></Labelled><div className="flex min-w-0 gap-2 sm:col-span-2"><div className="w-32 shrink-0"><select className={field} name="fo1" aria-label={t("Condition")} defaultValue="has">{[["has", "contains"], ["eq", "is"], ["gte", "at least"], ["lte", "at most"], ["ne", "is not"]].map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}</select></div><input className={field} name="fv1" aria-label={t("Value")} maxLength={80} /></div></> : null}{children}<button className={linkBtn} type="submit">{t("Show")}</button></div></form>;
}
export async function FilterChips({ path, c, more = {} }: { path: string; c: Choices; more?: Record<string, string> }) {
  const t = await tradeText(); if (!c.filters.length) return null;
  return <ul className="mb-4 flex flex-wrap gap-2 print:hidden" aria-label={t("Conditions")}>{c.filters.map((f, i) => <li key={i}><Link className="inline-flex min-h-9 items-center gap-2 rounded-full border border-slate-300 bg-white px-3 text-xs font-semibold" href={`${path}?${writeChoices({ ...c, filters: c.filters.filter((_, j) => j !== i), page: 1 }, more)}`}>{t(words(f.f))} {f.op && f.op !== "eq" ? t({ has: "contains", ne: "is not", gt: "more than", gte: "at least", lt: "less than", lte: "at most", in: "is one of", not_in: "is none of", empty: "is empty", filled: "is filled" }[f.op] ?? "") : ""} <b>{Array.isArray(f.v) ? f.v.map(v => words(v)).join(", ") : f.v}</b><span aria-label={t("Remove")}>×</span></Link></li>)}</ul>;
}
export async function PlainTable({ columns, rows, caption, limit = 200 }: { columns: Column[]; rows: Row[]; caption: string; limit?: number }) {
  const t = await tradeText(), say = await tradeSay(), cols = columns.filter(c => c.kind !== "id"), text = (c: Column, v: unknown) => c.kind === "text" && typeof v === "string" ? say(v, true) : show(c.kind, v, t);
  return <div className="relative overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">{t(caption)}</caption><thead><tr className="border-b border-slate-200 text-xs text-slate-600">{cols.map(c => <th key={c.k} scope="col" className={`px-3 py-2 font-semibold ${isNumber(c.kind) ? "text-right" : ""}`}>{t(c.label)}</th>)}</tr></thead><tbody>{rows.slice(0, limit).map((r, i) => { const link = entityLink(columns, r); return <tr key={i} className="border-b border-slate-100 align-top last:border-0 hover:bg-slate-50">{cols.map(c => <td key={c.k} className={`px-3 py-2 ${cellClass(c.kind, r[c.k])}`}>{link?.column === c.k ? <Link className="font-semibold underline" href={link.href}>{text(c, r[c.k])}</Link> : text(c, r[c.k])}</td>)}</tr>; })}</tbody></table></div>;
}
export { panel };
