"use client";
import Link from "next/link";
import { useState } from "react";
import { cellClass, isNumber } from "@/lib/trade/bi/format";
import { packCell } from "@/lib/trade/pack-words";
import type { Block } from "@/lib/trade/packs";
import { useTradeContext } from "./kit";
const SIZE = 10;
/** A table of a combined report on screen: ten lines first, all of them on request. The PDF always holds every line. */
export function PackTable({ title, block }: { title: string; block: Block }) {
  const { t, say } = useTradeContext(), own = (v: string, typed = true) => say(v, typed), [all, setAll] = useState(false), cols = block.columns ?? [], rows = block.rows ?? []; if (!rows.length) return <p className="rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-700">{t(block.empty ?? "Nothing recorded.")}</p>;
  const link = (k: string, r: Record<string, unknown>) => k === "number" && r.doc_id ? `/ims/documents/${r.doc_id}` : k === "document" && r.doc_id ? `/ims/documents/${r.doc_id}` : k === "bundle" && r.lot_id ? `/ims/stock/${r.lot_id}` : null;
  return <><div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label={t(title)}><table className="w-full text-left text-sm"><caption className="sr-only">{t(title)}</caption><thead><tr className="border-b border-slate-200 text-xs text-slate-600">{cols.map(c => <th key={c.k} scope="col" className={`px-3 py-2 font-semibold ${isNumber(c.kind) ? "text-right" : ""}`}>{t(c.label)}</th>)}</tr></thead>
    <tbody>{(all ? rows : rows.slice(0, SIZE)).map((r, i) => <tr key={i} className="border-b border-slate-100 align-top last:border-0">{cols.map(c => { const to = link(c.k, r), text = packCell(c, r, t, own); return <td key={c.k} className={`px-3 py-2 ${cellClass(c.kind, r[c.k])}`}>{to ? <Link className="font-semibold underline" href={to}>{text}</Link> : text}</td>; })}</tr>)}</tbody>
    {block.totals ? <tfoot><tr className="border-t-2 border-slate-300 font-bold">{cols.map(c => <td key={c.k} className={`px-3 py-2 ${cellClass(c.kind, block.totals![c.k])}`}>{block.totals![c.k] === undefined || block.totals![c.k] === null ? "" : packCell(c, block.totals!, t, own)}</td>)}</tr></tfoot> : null}</table></div>
    {rows.length > SIZE ? <button type="button" className={"mt-3 inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 print:hidden"} aria-expanded={all} onClick={() => setAll(!all)}>{all ? t("Show the first 10") : t("Show all {a} lines", { a: rows.length })}</button> : null}</>;
}
