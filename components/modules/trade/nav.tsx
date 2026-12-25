"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import type { NavSection } from "@/lib/trade/model";
import { tr } from "@/lib/trade/text";

/** The module's own menu: one row of sections, each opening its pages. */
export function TradeNav({ sections, pending, lang }: { sections: NavSection[]; pending: { approvals: number; alerts: number }; lang: "en" | "hi" }) {
  const path = usePathname(), search = useSearchParams(), here = `${path}${search.size ? `?${search}` : ""}`, root = useRef<HTMLElement>(null);
  useEffect(() => { root.current?.querySelectorAll("details[open]").forEach(d => d.removeAttribute("open")); }, [here]);
  const badge = (href: string) => href.endsWith("/approvals") ? pending.approvals : href.endsWith("/alerts") ? pending.alerts : 0;
  const item = (i: NavSection["items"][number]) => <li key={i.href}><Link href={i.href} aria-current={i.href === here ? "page" : undefined} className={`flex min-h-11 items-center justify-between rounded-xl px-3 text-sm font-semibold ${i.href === here ? "bg-sky-100" : "hover:bg-slate-100"}`}>
    <span>{lang === "hi" && i.hi ? i.hi : tr(lang, i.label)}</span>{badge(i.href) ? <span className="rounded-full bg-amber-200 px-2 text-xs">{badge(i.href)}</span> : null}</Link></li>;
  const waiting = pending.approvals + pending.alerts;
  return <nav ref={root} aria-label="Dealer menu" className="mb-4 min-w-0 print:hidden">
    <details className="rounded-2xl border border-slate-200 bg-white sm:hidden"><summary className="flex min-h-12 cursor-pointer items-center gap-2 px-4 text-sm font-bold">{lang === "hi" ? "मेनू" : "Menu"}{waiting ? <span className="rounded-full bg-amber-300 px-2 text-xs text-slate-950">{waiting}</span> : null}</summary><div className="max-h-[70vh] space-y-3 overflow-y-auto border-t border-slate-200 p-3">{sections.map(s => <section key={s.title}><h2 className="px-3 text-xs font-bold text-slate-600">{tr(lang, s.title)}</h2><ul>{s.items.map(item)}</ul></section>)}</div></details>
    <div className="hidden flex-wrap gap-2 sm:flex">{sections.map(s => { const active = s.items.some(i => i.href === here || (i.href !== "/ims" && !i.href.includes("?") && path.startsWith(i.href))), count = s.items.reduce((n, i) => n + badge(i.href), 0);
      return <details key={s.title} name="ims-menu" className="group relative">
        <summary className={`flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl border px-3 text-sm font-bold [&::-webkit-details-marker]:hidden ${active ? "border-slate-950 bg-slate-950 text-white" : "border-slate-200 bg-white text-slate-900"}`}>{tr(lang, s.title)}{count ? <span className="rounded-full bg-amber-300 px-2 text-xs text-slate-950">{count}</span> : null}</summary>
        <ul className="absolute left-0 z-40 mt-1 max-h-[70vh] w-72 max-w-[85vw] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
          {s.items.map(item)}
        </ul></details>; })}</div>
  </nav>;
}
/** For Omalco: which dealer's system is open. A dealer's own people never see this. */
export function DealerSwitch({ current, units, hq }: { current: string; units: { id: string; name: string }[]; hq: boolean }) {
  return <span className="flex flex-wrap items-center gap-3"><form action="/api/ims/open"><input type="hidden" name="to" value="/ims" /><select name="unit" aria-label="Open another dealer" className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold" defaultValue={current} onChange={e => e.currentTarget.form?.requestSubmit()}>{units.some(u => u.id === current) ? null : <option value={current}>—</option>}{units.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></form>{hq ? <Link className="text-sm font-bold underline" href="/dealers">All dealers</Link> : null}</span>;
}
