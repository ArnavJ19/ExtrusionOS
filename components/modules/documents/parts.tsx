import type { SopRef } from "@/lib/documents/values";
import Link from "next/link";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { DEPARTMENT_BY_CODE, DEPARTMENTS } from "@/lib/documents/departments";
import { STATE_LABEL, STATE_TONE, when } from "@/lib/documents/presentation";
import type { ListParams } from "@/lib/documents/commands";
import type { InstanceRow } from "@/lib/documents/views";

export const card = "rounded-2xl border border-neutral-200 bg-white";
export const control = "min-h-11 rounded-xl border border-neutral-300 bg-white px-3 text-sm";
export const linkButton = "inline-flex min-h-11 items-center justify-center rounded-xl border border-neutral-300 bg-white px-4 text-sm font-semibold hover:bg-neutral-50";
export const solidButton = "inline-flex min-h-11 items-center justify-center rounded-xl bg-neutral-900 px-4 text-sm font-semibold text-white hover:bg-neutral-700 disabled:opacity-60";

export const departmentLabel = (code: string) => DEPARTMENT_BY_CODE.get(code)?.label ?? code;
export function Problem({ children }: { children: ReactNode }) { return <p role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-950">{children}</p>; }
/** The approved procedure for this work, or a plain statement that there is none yet. */
export function ApplicableSop({ sops, area }: { sops: SopRef[]; area?: string }) {
  if (!sops.length) return <p className="text-sm">No procedure is filed{area ? ` under ${area}` : ""} yet. <Link className="font-semibold underline" href="/tasks/procedures/coverage">See SOP coverage</Link></p>;
  return <ul className="space-y-1 text-sm">{sops.map(s => <li key={s.id}><Link className="font-semibold underline" href={`/tasks/procedures/${s.id}`}>{s.title}</Link> <span className="text-neutral-700">{s.version === null ? "not released yet" : `version ${s.version}`}</span></li>)}</ul>;
}
export function StateBadge({ state }: { state: InstanceRow["state"] }) { return <Badge value={STATE_TONE[state]} label={STATE_LABEL[state]} />; }

export function hrefWith(path: string, params: ListParams, change: Partial<Record<keyof ListParams, string | number | undefined>>) {
  const next = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...params, page: undefined, ...change })) if (v !== undefined && v !== "" && !(k === "page" && Number(v) === 1)) next.set(k, String(v));
  const q = next.toString(); return q ? `${path}?${q}` : path;
}

/** Search and filters live in the address, so a filtered list can be shared, saved and opened again. */
export function Filters({ path, params, children, placeholder, keep = [] }: { path: string; params: ListParams; children?: ReactNode; placeholder: string; keep?: (keyof ListParams)[] }) {
  return <form action={path} className="flex flex-wrap items-end gap-3" role="search">
    {keep.map(k => params[k] !== undefined ? <input key={k} type="hidden" name={k} value={String(params[k])} /> : null)}
    <label className="min-w-[12rem] flex-1 text-sm font-semibold">Search<input type="search" name="q" defaultValue={params.q} placeholder={placeholder} maxLength={80} className={`${control} mt-1 w-full font-normal`} /></label>
    {children}<button className={solidButton}>Apply</button>
    {params.q || params.department || params.state || params.show || params.from || params.to ? <Link href={hrefWith(path, { page: 1 }, params.class ? { class: params.class } : {})} className="inline-flex min-h-11 items-center px-2 text-sm font-semibold underline">Clear</Link> : null}
  </form>;
}
export function Choice({ name, label, value, options, all = "All" }: { name: string; label: string; value?: string; options: [string, string][]; all?: string }) {
  return <label className="text-sm font-semibold">{label}<select name={name} defaultValue={value ?? ""} className={`${control} mt-1 block w-full font-normal`}><option value="">{all}</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>;
}
export const departmentOptions = DEPARTMENTS.map(d => [d.code, d.label] as [string, string]);

export function SortHead({ path, params, field, children }: { path: string; params: ListParams; field: string; children: ReactNode }) {
  const active = params.sort === field ? "ascending" : params.sort === `-${field}` ? "descending" : "none";
  return <th scope="col" aria-sort={active} className="px-3 py-2 text-left"><Link href={hrefWith(path, params, { sort: active === "ascending" ? `-${field}` : field })} className="font-bold hover:underline">{children}{active === "ascending" ? " ↑" : active === "descending" ? " ↓" : ""}</Link></th>;
}
export function Head({ children }: { children?: ReactNode }) { return <th scope="col" className="px-3 py-2 text-left font-bold">{children}</th>; }

export function Pages({ path, params, total, size = 10 }: { path: string; params: ListParams; total: number; size?: number }) {
  const last = Math.max(1, Math.ceil(total / size));
  return <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-100 px-3 py-3 text-sm text-neutral-600">
    <p>{total ? `${(params.page - 1) * size + 1} to ${Math.min(params.page * size, total)} of ${total}` : "No records"}</p>
    <div className="flex gap-2">{params.page > 1 ? <Link className={linkButton} href={hrefWith(path, params, { page: params.page - 1 })}>Previous</Link> : null}{params.page < last ? <Link className={linkButton} href={hrefWith(path, params, { page: params.page + 1 })}>Next</Link> : null}</div>
  </nav>;
}

export function InstanceTable({ rows, path, params, total }: { rows: InstanceRow[]; path?: string; params?: ListParams; total?: number }) {
  const sort = path && params;
  return <div className={`${card} overflow-hidden`}><div className="overflow-x-auto"><table className="w-full min-w-[46rem] text-sm">
    <thead className="border-b border-neutral-200 bg-neutral-50"><tr>{sort ? <SortHead path={path} params={params} field="number">Document</SortHead> : <Head>Document</Head>}{sort ? <SortHead path={path} params={params} field="title">Title</SortHead> : <Head>Title</Head>}<Head>For</Head><Head>Status</Head><Head>Still missing</Head>{sort ? <SortHead path={path} params={params} field="due">Due</SortHead> : <Head>Due</Head>}{sort ? <SortHead path={path} params={params} field="created">Created</SortHead> : <Head>Created</Head>}</tr></thead>
    <tbody className="divide-y divide-neutral-100">{rows.map(r => <tr key={r.id} className="relative hover:bg-neutral-50">
      <td className="px-3 py-2.5 font-semibold"><Link href={`/documents/generated/${r.id}`} className="whitespace-nowrap underline-offset-2 after:absolute after:inset-0 hover:underline">{r.number}</Link>{r.revision > 1 ? <span className="ml-1 text-xs text-neutral-600">Rev {r.revision}</span> : null}</td>
      <td className="px-3 py-2.5">{r.title}<span className="block text-xs text-neutral-600">{departmentLabel(r.department)}</span></td>
      <td className="whitespace-nowrap px-3 py-2.5">{r.label ?? <span className="text-neutral-500">Not linked</span>}</td>
      <td className="px-3 py-2.5"><StateBadge state={r.state} />{r.discrepancy ? <span className="mt-1 block text-xs font-bold text-red-700">Discrepancy</span> : null}</td>
      <td className="px-3 py-2.5 tabular-nums">{r.route === "none" ? "" : r.missing || "None"}</td>
      <td className={`whitespace-nowrap px-3 py-2.5 ${r.overdue ? "font-bold text-red-700" : ""}`}>{when(r.due_at)}{r.overdue ? " (overdue)" : ""}</td>
      <td className="whitespace-nowrap px-3 py-2.5">{when(r.created_at)}<span className="block text-xs text-neutral-600">{r.automatic ? "Automatic" : r.created_by}</span></td></tr>)}</tbody></table></div>
    {!rows.length ? <p className="p-6 text-sm text-neutral-600">No documents match.</p> : null}
    {sort && total !== undefined ? <Pages path={path} params={params} total={total} /> : null}</div>;
}
