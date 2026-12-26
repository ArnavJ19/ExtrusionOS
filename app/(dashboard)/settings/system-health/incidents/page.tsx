import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { IncidentProgress, OpenIncidentForm } from "@/components/modules/operations/incident-forms";
import { getSessionContext } from "@/lib/auth";
import { operationsHealthAction } from "@/lib/actions/operations-health";
import { HEALTH_SIGNAL_KEYS, INCIDENT_SORTS, INCIDENT_STATUSES, OPERATIONS_HEALTH_ROLES, incidentListSchema } from "@/lib/operations/health";

type Status = (typeof INCIDENT_STATUSES)[number] | "active";
type Signal = (typeof HEALTH_SIGNAL_KEYS)[number];
type Sort = (typeof INCIDENT_SORTS)[number];
const SORT_LABEL: Record<Sort, string> = { newest: "Newest first", oldest: "Oldest first", severity: "Most severe first" };
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const FILTERS: Array<[Status, string]> = [["active", "Open and contained"], ["resolved", "Resolved"]];
const SEVERITY = { critical: "bg-rose-600 text-white", major: "bg-amber-500 text-white", minor: "bg-slate-200 text-slate-800" } as const;
const when = (value: string | null) => value ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : "";

// Phase 16 (§51): operational incidents: what went wrong, who recorded it, how it was contained and resolved.
export default async function IncidentsPage({ searchParams }: { searchParams: Promise<{ page?: string; status?: string; signal?: string; new?: string; q?: string; sort?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(OPERATIONS_HEALTH_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const params = await searchParams;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const status: Status = FILTERS.some(([s]) => s === params.status) ? params.status as Status : "active";
  const signal = (HEALTH_SIGNAL_KEYS as readonly string[]).includes(params.signal ?? "") ? params.signal as Signal : undefined;
  const search = (params.q ?? "").trim().slice(0, 80);
  const sort: Sort = (INCIDENT_SORTS as readonly string[]).includes(params.sort ?? "") ? params.sort as Sort : "newest";
  const showForm = Boolean(signal) || params.new === "1";
  // Recording an incident is its own view; the register is not shown under the form.
  const result = showForm ? null : await operationsHealthAction({ command: "incidents", payload: { page, status, ...(search ? { search } : {}), ...(sort !== "newest" ? { sort } : {}) } });
  const data = result?.success ? incidentListSchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (next: { page?: number; status?: Status; sort?: Sort }) => {
    const nextSort = next.sort ?? sort;
    const q = new URLSearchParams({ ...((next.status ?? status) !== "active" ? { status: next.status ?? status } : {}), ...(search ? { q: search } : {}),
      ...(nextSort !== "newest" ? { sort: nextSort } : {}), ...(next.page && next.page > 1 ? { page: String(next.page) } : {}) });
    return `/settings/system-health/incidents${q.size ? `?${q}` : ""}`;
  };
  return <div className="space-y-5">
    <PageHeader title="Incidents" description="What went wrong, how it was contained, and the cause and fix." backHref="/settings/system-health" backLabel="System health" density="compact"
      actions={showForm ? undefined : <Link href="/settings/system-health/incidents?new=1" className="min-h-11 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Record an incident</Link>} />
    {showForm ? <><OpenIncidentForm signal={signal} /><Link href="/settings/system-health/incidents" className="text-sm font-semibold underline">Back to the register</Link></> : <>
    <form method="get" className="flex flex-wrap items-end gap-2 text-sm" role="search">
      {status !== "active" ? <input type="hidden" name="status" value={status} /> : null}
      <label className="grid gap-1 font-semibold">Search title, impact or resolution
        <input name="q" defaultValue={search} maxLength={80} className="min-h-11 w-72 rounded-xl border border-slate-300 px-3" /></label>
      <label className="grid gap-1 font-semibold">Order
        <select name="sort" defaultValue={sort} className="min-h-11 rounded-xl border border-slate-300 px-3">
          {INCIDENT_SORTS.map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}</select></label>
      <button className="min-h-11 rounded-xl bg-slate-900 px-4 font-semibold text-white">Apply</button>
      {search || sort !== "newest" ? <Link href={`/settings/system-health/incidents${status !== "active" ? `?status=${status}` : ""}`} className="min-h-11 py-2.5 underline">Clear</Link> : null}
    </form>
    <nav aria-label="Filter incidents" className="flex flex-wrap gap-2">{FILTERS.map(([s, label]) =>
      <Link key={s} href={href({ status: s, page: 1 })} aria-current={status === s ? "true" : undefined}
        className={`min-h-11 rounded-xl border px-4 py-2.5 text-sm font-semibold ${status === s ? "border-orange bg-orange/10" : "bg-white"}`}>{label}</Link>)}</nav>
    {result && !result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>Incidents could not be read. Refresh and retry.</p> : <>
      {data.rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600">{search ? `No incident matches “${search}”.` : status === "active" ? "No open incident." : "No resolved incident yet."}</p>
        : <ul className="space-y-3">{data.rows.map((r) => <li key={r.id} className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">
          <div className="flex flex-wrap items-center gap-2"><span className={`rounded-full px-2 py-0.5 text-xs font-bold ${SEVERITY[r.severity]}`}>{r.severity}</span>
            <span className="font-semibold">{r.title}</span><span className="text-xs text-slate-500">{r.status === "open" ? "Open" : r.status === "mitigated" ? "Contained" : "Resolved"}</span></div>
          <p className="mt-1 text-xs text-slate-600">Recorded {when(r.opened_at)} by {r.opened_by ?? "staff"}{r.signal_key ? ` · signal: ${r.signal_key.replace(/_/g, " ")}` : ""}</p>
          {r.impact ? <p className="mt-1">{r.impact}</p> : null}
          {r.mitigation ? <p className="mt-1"><span className="font-semibold">Contained {when(r.mitigated_at)}:</span> {r.mitigation}</p> : null}
          {r.resolution ? <p className="mt-1"><span className="font-semibold">Resolved {when(r.resolved_at)} by {r.resolved_by ?? "staff"}:</span> {r.resolution}</p> : null}
          {r.status !== "resolved" ? <IncidentProgress id={r.id} status={r.status} /> : null}
        </li>)}</ul>}
      {pages > 1 ? <nav aria-label="Pages" className="flex items-center gap-3 text-sm">
        {page > 1 ? <Link href={href({ page: page - 1 })} className="underline">Previous</Link> : null}<span>Page {page} of {pages}</span>
        {page < pages ? <Link href={href({ page: page + 1 })} className="underline">Next</Link> : null}</nav> : null}
    </>}
    </>}
  </div>;
}
