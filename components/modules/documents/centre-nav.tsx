"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { CentreGroup } from "@/lib/documents/presentation";

/** The sections of the Reports & Documents Centre: a side list on a desktop, one menu on a phone or tablet. */
export function CentreNav({ groups }: { groups: CentreGroup[] }) {
  const path = usePathname(), kind = useSearchParams().get("class"), router = useRouter();
  const links = groups.flatMap(g => g.links), base = (href: string) => href.split("?")[0], kindOf = (href: string) => new URLSearchParams(href.split("?")[1] ?? "").get("class");
  const current = links.filter(l => base(l.href) === "/documents" ? path === "/documents" : path === base(l.href) || path.startsWith(`${base(l.href)}/`)).find(l => kindOf(l.href) === (path === "/documents/library" ? kind : null))?.href ?? (path.startsWith("/documents/reports/") ? "/documents/library" : "/documents");
  return <nav aria-label="Reports and documents" className="lg:w-56 lg:shrink-0 print:hidden">
    <label className="block text-sm font-semibold lg:hidden">Section
      <select value={current} onChange={e => router.push(e.target.value)} className="mt-1 min-h-11 w-full rounded-xl border bg-white px-3">{groups.map(g => <optgroup key={g.label} label={g.label}>{g.links.map(l => <option key={l.href} value={l.href}>{l.label}</option>)}</optgroup>)}</select></label>
    <div className="hidden space-y-4 lg:block">{groups.map(g => <div key={g.label}><p className="px-3 text-xs font-bold text-neutral-500">{g.label}</p>
      <ul className="mt-1 space-y-0.5">{g.links.map(l => <li key={l.href}><Link href={l.href} aria-current={l.href === current ? "page" : undefined} className={`block rounded-lg px-3 py-1.5 text-sm ${l.href === current ? "bg-orange/10 font-bold text-violet-800" : "font-medium text-neutral-700 hover:bg-neutral-100"}`}>{l.label}</Link></li>)}</ul></div>)}</div>
  </nav>;
}
