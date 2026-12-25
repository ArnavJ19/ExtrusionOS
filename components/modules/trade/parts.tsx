import Link from "next/link";
import type { ReactNode } from "react";
import { statusTone, words } from "@/lib/trade/model";
import { tradeSay, tradeText } from "@/lib/trade/server";

// Server-rendered pieces shared by the dealer pages.
export const panel = "min-w-0 rounded-3xl border border-slate-200 bg-white p-4 sm:p-5";
export const linkBtn = "inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-950 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600";
export const mainBtn = "inline-flex min-h-11 items-center justify-center rounded-xl bg-slate-950 px-4 text-sm font-bold text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600";
export const field = "min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950";
export type Query = Record<string, string | string[] | undefined>;
export const one = (q: Query, k: string) => typeof q[k] === "string" ? (q[k] as string).trim() : "";
export const pageOf = (q: Query) => Math.max(1, Math.min(100000, Math.trunc(Number(one(q, "page")) || 1)));
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Status = async ({ value }: { value: string | null | undefined }) => <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${statusTone(value)}`}>{(await tradeText())(words(value))}</span>;
export const Problem = async ({ text }: { text: string }) => <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-900">{(await tradeSay())(text)}</p>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-700">{children}</p>;
export async function Facts({ items }: { items: [string, ReactNode][] }) {
  const t = await tradeText();
  const shown = items.filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== "—");
  return <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-4">{shown.map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-xs font-semibold text-slate-600">{t(k)}</dt><dd className="font-semibold text-slate-950 [overflow-wrap:anywhere]">{v}</dd></div>)}</dl>;
}
export type Col = { label: string; num?: boolean; cell: (r: any) => ReactNode };
/** A table on wide screens and stacked cards on phones, from one definition. The first column is the row's name. */
export async function Table({ cols, rows, caption: title, id }: { cols: Col[]; rows: any[]; caption: string; id?: (r: any, i: number) => string }) {
  const t = await tradeText(), caption = t(title), key = (r: any, i: number) => id?.(r, i) ?? r.id ?? String(i);
  return <><ul className="space-y-2 md:hidden" aria-label={caption}>{rows.map((r, i) => <li key={key(r, i)} className="rounded-2xl border border-slate-200 bg-white p-3 text-sm"><div className="font-bold">{cols[0].cell(r)}</div><dl className="mt-2 grid grid-cols-2 gap-2">{cols.slice(1).map(c => <div key={c.label} className="min-w-0"><dt className="text-xs text-slate-600">{t(c.label || "Action")}</dt><dd className="[overflow-wrap:anywhere]">{c.cell(r)}</dd></div>)}</dl></li>)}</ul>
    <div className="relative hidden overflow-x-auto md:block"><table className="w-full text-left text-sm"><caption className="sr-only">{caption}</caption><thead><tr className="border-b border-slate-200 text-xs text-slate-600">{cols.map(c => <th key={c.label} scope="col" className={`px-3 py-2 font-semibold ${c.num ? "text-right" : ""}`}>{c.label ? t(c.label) : <span className="sr-only">{t("Action")}</span>}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={key(r, i)} className="border-b border-slate-100 align-top last:border-0 hover:bg-slate-50">{cols.map(c => <td key={c.label} className={`px-3 py-2.5 ${c.num ? "text-right tabular-nums" : ""}`}>{c.cell(r)}</td>)}</tr>)}</tbody></table></div></>;
}
export async function Pager({ path, query, page, size, total, param = "page" }: { path: string; query: Query; page: number; size: number; total: number; param?: string }) {
  const t = await tradeText(), pages = Math.max(1, Math.ceil(total / size)), href = (n: number) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(query)) if (typeof v === "string" && v && k !== param) p.set(k, v); p.set(param, String(n)); return `${path}?${p}`; };
  return <nav aria-label="Pages" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm"><span className="text-slate-700">{total === 0 ? t("No records") : t("{a} to {b} of {n}", { a: (page - 1) * size + 1, b: Math.min(page * size, total), n: total.toLocaleString("en-IN") })}</span>{pages > 1 ? <span className="flex gap-2">{page > 1 ? <Link className={linkBtn} href={href(page - 1)}>{t("Previous")}</Link> : null}{page < pages ? <Link className={linkBtn} href={href(page + 1)}>{t("Next")}</Link> : null}</span> : null}</nav>;
}
/** A plain GET form: filters live in the address, so a view can be bookmarked and shared. */
export async function Filters({ path, keep = {}, children }: { path: string; keep?: Record<string, string>; children: ReactNode }) {
  const t = await tradeText();
  return <form action={path} className="mb-4 grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">{Object.entries(keep).filter(([, v]) => v).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}{children}<button className={linkBtn} type="submit">{t("Show")}</button></form>;
}
export const Labelled = async ({ label, children }: { label: string; children: ReactNode }) => <label className="block min-w-0 text-sm font-semibold"><span className="mb-1 block">{(await tradeText())(label)}</span>{children}</label>;
export const Search = ({ value, label = "Search" }: { value: string; label?: string }) => <Labelled label={label}><input className={field} type="search" name="search" defaultValue={value} maxLength={80} /></Labelled>;
export const SiteFilter = async ({ sites, value }: { sites: { id: string; name: string }[]; value: string }) => sites.length > 1 ? <Labelled label="Site"><select className={field} name="site_id" defaultValue={value}><option value="">{(await tradeText())("All my sites")}</option>{sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Labelled> : null;
export const Tabs = ({ items, label }: { items: { href: string; label: string; on: boolean }[]; label: string }) => <nav aria-label={label} className="mb-4 flex flex-wrap gap-2">{items.map(i => <Link key={i.href} href={i.href} aria-current={i.on ? "page" : undefined} className={`inline-flex min-h-11 items-center rounded-xl border px-3 text-sm font-bold ${i.on ? "border-slate-950 bg-slate-950 text-white" : "border-slate-200 bg-white"}`}>{i.label}</Link>)}</nav>;
