"use client";
import Link from "next/link";
import { useDeferredValue, useState } from "react";
import { input, useTradeContext } from "@/components/modules/trade/kit";
/** Finds a report or form by number or by any word of its name, in both languages. */
export function ReportSearch({ items, label = "Find a report" }: { items: { n: number; title: string; href: string; area: string }[]; label?: string }) {
  const { t } = useTradeContext(), [q, setQ] = useState(""), text = useDeferredValue(q.trim().toLowerCase()), hits = text ? items.filter(i => String(i.n) === text || text.split(/\s+/).every(w => `${i.title} ${t(i.title)} ${i.area}`.toLowerCase().includes(w))).slice(0, 12) : [];
  return <div className="rounded-3xl border border-slate-200 bg-white p-4"><label className="block text-sm font-semibold">{t(label)}<input type="search" className={`${input} mt-1`} value={q} maxLength={60} placeholder={t("Name or number")} onChange={e => setQ(e.target.value)} /></label>{text ? <ul className="mt-2" aria-live="polite">{hits.length ? hits.map(h => <li key={h.n}><Link className="flex min-h-11 items-center gap-3 rounded-lg px-2 text-sm font-semibold hover:bg-slate-50" href={h.href}><span className="w-8 text-right text-xs font-normal text-slate-500">{h.n}</span>{t(h.title)}<span className="ml-auto text-xs font-normal text-slate-600">{t(h.area)}</span></Link></li>) : <li className="px-2 py-2 text-sm text-slate-600">{t("Nothing found")}</li>}</ul> : null}</div>;
}
