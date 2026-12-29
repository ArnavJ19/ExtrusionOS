import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { governanceAction } from "@/lib/actions/governance";
import { AUDIT_DOMAINS, GOVERNANCE_ROLES, PROTECTION_LABEL, PROTECTIONS, auditCoverageSchema } from "@/lib/governance/security";
import { labelize } from "@/types/app";

type Domain = (typeof AUDIT_DOMAINS)[number];
type Protection = (typeof PROTECTIONS)[number];
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const DOMAIN_LABEL: Record<Domain, string> = { manufacturing: "Manufacturing", inventory: "Inventory", approval: "Approvals", financial: "Financial" };
const STYLE: Record<Protection, string> = { append_only: "bg-emerald-100 text-emerald-900", history: "bg-sky-100 text-sky-900", gap: "bg-rose-100 text-rose-900", missing: "bg-slate-200 text-slate-800" };

// Phase 15 §48: how each consequential manufacturing, inventory, approval and financial record is kept traceable:
// append-only (a correction is a new record) or every change kept with its previous and new values, actor and time.
export default async function AuditCoveragePage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string; domain?: string; protection?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(GOVERNANCE_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const params = await searchParams;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const search = (params.q ?? "").trim().slice(0, 80);
  const domain = (AUDIT_DOMAINS as readonly string[]).includes(params.domain ?? "") ? params.domain as Domain : undefined;
  const protection = (PROTECTIONS as readonly string[]).includes(params.protection ?? "") ? params.protection as Protection : undefined;
  const result = await governanceAction({ command: "audit_coverage", page, ...(search ? { search } : {}), ...(domain ? { domain } : {}), ...(protection ? { protection } : {}) });
  const data = result.success ? auditCoverageSchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (next: { page?: number; domain?: Domain | null; protection?: Protection | null }) => {
    const d = next.domain === undefined ? domain : next.domain ?? undefined;
    const pr = next.protection === undefined ? protection : next.protection ?? undefined;
    const q = new URLSearchParams({ ...(search ? { q: search } : {}), ...(d ? { domain: d } : {}), ...(pr ? { protection: pr } : {}), ...(next.page && next.page > 1 ? { page: String(next.page) } : {}) });
    return `/settings/security/audit-coverage${q.size ? `?${q}` : ""}`;
  };
  return <div className="space-y-5">
    <PageHeader title="Audit coverage" description="How each consequential record keeps who changed what, the previous and new values, and when."
      backHref="/settings/security" backLabel="Security" density="compact" />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>The coverage could not be read. Refresh and retry.</p> : <>
      <nav aria-label="Filter by protection" className="grid gap-3 sm:grid-cols-3">{(["append_only", "history", "gap"] as const).map((key) =>
        <Link key={key} href={href({ protection: protection === key ? null : key, page: 1 })} aria-current={protection === key ? "true" : undefined}
          className={`rounded-2xl border bg-white p-4 hover:border-orange/60 ${protection === key ? "border-orange ring-2 ring-orange/30" : "border-slate-200"}`}>
          <p className="text-sm font-semibold text-slate-600">{PROTECTION_LABEL[key]}</p>
          <p className="mt-1 text-2xl font-black tabular-nums">{data.protections[key] ?? 0}</p>
        </Link>)}</nav>
      <form className="flex flex-wrap items-center gap-2" role="search">
        {protection ? <input type="hidden" name="protection" value={protection} /> : null}
        <label className="sr-only" htmlFor="ac-domain">Area</label>
        <select id="ac-domain" name="domain" defaultValue={domain ?? ""} className="min-h-11 rounded-xl border bg-white px-3">
          <option value="">All areas</option>{AUDIT_DOMAINS.map((d) => <option key={d} value={d}>{DOMAIN_LABEL[d]}</option>)}</select>
        <label className="sr-only" htmlFor="ac-q">Search records</label>
        <input id="ac-q" name="q" defaultValue={search} placeholder="Record name" className="min-h-11 w-64 max-w-full rounded-xl border px-3" />
        <button className="min-h-11 rounded-xl border bg-white px-4 font-semibold">Show</button></form>
      {data.rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600">No record matches.</p>
        : <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white"><table className="w-full min-w-[760px] text-sm">
          <thead className="bg-slate-50 text-left"><tr><th scope="col" className="p-3">Record</th><th scope="col" className="p-3">Protection</th>
            <th scope="col" className="p-3">Who and why</th><th scope="col" className="p-3">When</th><th scope="col" className="p-3">Direct edits by signed-in users</th></tr></thead>
          <tbody>{data.rows.map((r) => <tr key={r.table} className="border-t align-top">
            <td className="p-3"><span className="font-semibold">{labelize(r.table)}</span><span className="block text-xs text-slate-500">{DOMAIN_LABEL[r.domain]}</span></td>
            <td className="p-3"><span className={`inline-block rounded-lg px-2 py-0.5 text-xs font-bold ${STYLE[r.protection]}`}>{PROTECTION_LABEL[r.protection]}</span></td>
            <td className="p-3 text-xs text-slate-600">{r.actor ? `Actor: ${labelize(r.actor)}` : "Actor: audit trail"}{r.reason ? <span className="block">Reason: {labelize(r.reason)}</span> : null}</td>
            <td className="p-3 text-xs text-slate-600">{r.event_time ? `Event: ${labelize(r.event_time)}` : "Event: as recorded"}{r.recorded_time ? <span className="block">Recorded: {labelize(r.recorded_time)}</span> : null}</td>
            <td className="p-3 text-xs">{r.direct_update || r.direct_delete ? `${[r.direct_update ? "Update" : null, r.direct_delete ? "delete" : null].filter(Boolean).join(" and ")} within row policies${r.protection === "append_only" ? ", refused by the append-only guard" : ""}` : "None: database commands only"}</td>
          </tr>)}</tbody></table></div>}
      {pages > 1 ? <nav aria-label="Pages" className="flex items-center gap-3 text-sm">
        {page > 1 ? <Link href={href({ page: page - 1 })} className="underline">Previous</Link> : null}
        <span>Page {page} of {pages}</span>
        {page < pages ? <Link href={href({ page: page + 1 })} className="underline">Next</Link> : null}</nav> : null}
    </>}
  </div>;
}
