import Link from "next/link";
import type { ReactNode } from "react";
import { serviceHref } from "@/lib/customer-service/models";

export const field = "mt-1 block min-h-10 field-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
export const serviceLink = "font-semibold text-slate-800 underline underline-offset-4 hover:text-slate-600";
export const gridFields = "grid gap-3 sm:grid-cols-2";
export const table = "w-full border-collapse text-left text-sm [&_td]:border-b [&_td]:border-slate-100 [&_td]:px-3 [&_td]:py-3 [&_th]:border-b [&_th]:border-slate-200 [&_th]:bg-slate-50 [&_th]:px-3 [&_th]:py-3 [&_th]:text-xs [&_th]:font-semibold [&_th]:text-slate-600";

export function ServiceHeading({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return <header className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5">
    <div><h1 className="text-3xl font-bold tracking-tight text-slate-950">{title}</h1>
      {description && <p className="mt-2 max-w-3xl text-sm text-slate-600">{description}</p>}</div>
    {children && <nav aria-label="Related pages" className="flex flex-wrap gap-4 text-sm">{children}</nav>}
  </header>;
}

export function Panel({ title, children, description }: { title: string; children: ReactNode; description?: string }) {
  return <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
    <div><h2 className="text-lg font-bold text-slate-950">{title}</h2>
      {description && <p className="mt-1 text-sm text-slate-600">{description}</p>}</div>
    {children}
  </section>;
}

export function Row({ children }: { children: ReactNode }) {
  return <li className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3 text-sm">{children}</li>;
}

export function Pill({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "warn" | "bad" }) {
  const color = { neutral: "bg-slate-100 text-slate-700", good: "bg-emerald-50 text-emerald-800",
    warn: "bg-amber-50 text-amber-900", bad: "bg-red-50 text-red-800" }[tone];
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${color}`}>{children}</span>;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block text-sm font-semibold text-slate-700">{label}{children}</label>;
}

export function SearchForm({ path, search, filters = {}, label = "Search records", children }: {
  path: string; search: string; filters?: Record<string, string | undefined>; label?: string; children?: ReactNode;
}) {
  return <form method="get" action={path} className="flex flex-wrap items-end gap-3">
    {Object.entries(filters).filter(([, value]) => value).map(([key, value]) => <input key={key} name={key} type="hidden" value={value} />)}
    <Field label={label}><input className={field} type="search" name="search" maxLength={80} defaultValue={search} /></Field>
    {children}
    <button className="min-h-10 rounded-lg border border-slate-300 bg-white px-4 font-semibold hover:bg-slate-50">Search</button>
  </form>;
}

export function Pagination({ path, page, next, filters = {} }: {
  path: string; page: number; next: boolean; filters?: Record<string, string | number | undefined>;
}) {
  return <nav aria-label="Pages" className="flex flex-wrap items-center gap-5 text-sm">
    {page > 1 && <Link className={serviceLink} href={serviceHref(path, { ...filters, page: page - 1 })}>Previous</Link>}
    <span className="text-slate-600">Page {page}</span>
    {next && page < 10000 && <Link className={serviceLink} href={serviceHref(path, { ...filters, page: page + 1 })}>Next</Link>}
  </nav>;
}

export function Unavailable({ children }: { children: ReactNode }) {
  return <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">{children}</p>;
}

export function fileHref(filters: Record<string, string | number | undefined>) {
  return serviceHref("/api/service-files", filters);
}
