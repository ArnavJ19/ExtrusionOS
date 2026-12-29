import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { readReferenceHealth } from "@/lib/database/master-data";

function label(identifier: string) {
  return identifier.replaceAll("_", " ");
}

export default async function ReferenceHealthPage() {
  const c = await getSessionContext();
  if (c.dealerId || !["owner", "admin"].includes(c.role)) redirect("/dashboard");
  const entries = await readReferenceHealth().catch(() => null);
  const totals = entries ? [
    ["References checked", entries.length],
    ["Validated keys", entries.filter(entry => entry.validated).length],
    ["Unresolved references", entries.reduce((count, entry) => count + entry.unresolved, 0)]
  ] as const : [];

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="space-y-3">
        <Link className="text-sm font-semibold text-slate-700 underline-offset-4 hover:underline" href="/settings/master-cleanup">Master data governance</Link>
        <h1 className="text-2xl font-bold text-slate-950 sm:text-3xl">Reference health</h1>
        <p className="text-sm text-slate-600">Check links from factory and commercial records to their master records.</p>
        <Link className="block text-sm font-semibold underline" href="/settings/data-health/structural">Review structural reference checks</Link>
      </header>
      {entries ? (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {totals.map(([title, count]) => (
              <div key={title} className="rounded-xl border border-slate-200 bg-white p-4">
                <dt className="text-sm text-slate-600">{title}</dt><dd className="mt-1 text-2xl font-bold">{count}</dd>
              </div>
            ))}
          </dl>
          <ul className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white">
            {entries.map(entry => (
              <li key={entry.constraint} className="grid gap-1 p-3 text-sm sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] sm:gap-4">
                <div><p className="font-semibold capitalize">{label(entry.table)}</p><p className="text-slate-600">{label(entry.column)}</p></div>
                <p className="capitalize text-slate-700">{entry.parent ? label(entry.parent) : "Source review required"}</p>
                <div>
                  <p className={entry.validated ? "font-semibold text-emerald-800" : "font-semibold text-amber-800"}>{entry.validated ? "Validated" : "Needs reconciliation"}</p>
                  <p className="text-slate-600">{entry.unresolved} unresolved</p>
                </div>
                {entry.examples.length ? <details className="sm:col-span-3"><summary className="cursor-pointer">Example unresolved records</summary>
                  <ul className="space-y-2 pt-2">{entry.examples.map(row => <li key={row.id} className="break-all text-xs">{row.id} / missing {row.missing_parent_id}</li>)}</ul>
                </details> : null}
              </li>
            ))}
          </ul>
        </>
      ) : <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900">Reference health could not be loaded. Reload this page to try again.</p>}
    </div>
  );
}
