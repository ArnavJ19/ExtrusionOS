import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { RecordDrillForm, ReviewDrillForm, type BackupChoice } from "@/components/modules/operations/continuity-forms";
import { getSessionContext } from "@/lib/auth";
import { continuityAction } from "@/lib/actions/continuity";
import { BACKUP_KIND_LABEL, CONTINUITY_ROLES, DRILL_KIND_LABEL, DRILL_KINDS, PROPOSED_OBJECTIVES, backupListSchema, drillListSchema } from "@/lib/continuity/continuity";

type Kind = (typeof DRILL_KINDS)[number];
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const when = (value: string) => new Date(value).toLocaleString("en-IN");
const OUTCOME = { passed: "bg-emerald-100 text-emerald-900", partial: "bg-amber-500 text-white", failed: "bg-rose-600 text-white" } as const;

// Phase 17 (§52): recovery drills with measured data loss (RPO) and downtime (RTO). A drill counts only after a
// second person confirms it; the objectives are met only by a confirmed, passed database restore within target.
export default async function ContinuityDrillsPage({ searchParams }: { searchParams: Promise<{ page?: string; kind?: string; new?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(CONTINUITY_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const params = await searchParams;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const kind = (DRILL_KINDS as readonly string[]).includes(params.kind ?? "") ? params.kind as Kind : undefined;
  const showForm = params.new === "1";
  const [result, backups] = await Promise.all([
    continuityAction({ command: "drills", payload: { page, ...(kind ? { kind } : {}) } }),
    showForm ? continuityAction({ command: "backups", payload: { page: 1 } }) : Promise.resolve(null),
  ]);
  const data = result.success ? drillListSchema.safeParse(result.data).data : undefined;
  const choices: BackupChoice[] = backups?.success ? (backupListSchema.safeParse(backups.data).data?.rows ?? [])
    .map((b) => ({ id: b.id, kind: b.kind, label: `${BACKUP_KIND_LABEL[b.kind]} · ${when(b.taken_at)} · ${b.location_label}` })) : [];
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (next: { page?: number; kind?: Kind | null }) => {
    const k = next.kind === null ? undefined : next.kind ?? kind;
    const q = new URLSearchParams({ ...(k ? { kind: k } : {}), ...(next.page && next.page > 1 ? { page: String(next.page) } : {}) });
    return `/settings/continuity/drills${q.size ? `?${q}` : ""}`;
  };
  return <div className="space-y-5">
    <PageHeader title="Recovery drills" description={`Each drill's data loss and downtime against the proposed ${PROPOSED_OBJECTIVES.rpo_minutes}-minute RPO and ${PROPOSED_OBJECTIVES.rto_minutes / 60}-hour RTO.`}
      backHref="/settings/continuity" backLabel="Business continuity" density="compact"
      actions={showForm ? undefined : <Link href="/settings/continuity/drills?new=1" className="min-h-11 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Record a drill</Link>} />
    {showForm ? <RecordDrillForm backups={choices} /> : null}
    <nav aria-label="Filter drills" className="flex flex-wrap gap-2">
      {([[null, "All"], ...DRILL_KINDS.map((k) => [k, DRILL_KIND_LABEL[k]])] as Array<[Kind | null, string]>).map(([k, label]) =>
        <Link key={label} href={href({ kind: k, page: 1 })} aria-current={(kind ?? null) === k ? "true" : undefined}
          className={`min-h-11 rounded-xl border px-4 py-2.5 text-sm font-semibold ${(kind ?? null) === k ? "border-orange bg-orange/10" : "bg-white"}`}>{label}</Link>)}</nav>
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>Drills could not be read. Refresh and retry.</p> : <>
      {data.rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600">No drill recorded yet. The recovery objectives stay unproven until one is run and confirmed.</p>
        : <ul className="space-y-3">{data.rows.map((d) => <li key={d.id} className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">
          <div className="flex flex-wrap items-center gap-2"><span className={`rounded-full px-2 py-0.5 text-xs font-bold ${OUTCOME[d.outcome]}`}>{d.outcome}</span>
            <span className="font-semibold">{DRILL_KIND_LABEL[d.kind]}</span><span className="text-xs text-slate-500">{when(d.finished_at)}</span>
            {d.meets_objectives ? <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-bold text-white">Meets objectives</span> : null}</div>
          <p className="mt-1">Downtime {d.rto_minutes} min{d.rpo_minutes !== null ? ` · data lost ${d.rpo_minutes} min` : ""} · {d.checks.filter((c) => c.passed).length} of {d.checks.length} checks passed</p>
          <ul className="mt-1 list-disc pl-5 text-xs text-slate-700">{d.checks.map((c, n) => <li key={n}>{c.passed ? "Passed" : "Failed"}: {c.name}</li>)}</ul>
          {d.notes ? <p className="mt-1 text-slate-700">{d.notes}</p> : null}
          <p className="mt-1 text-xs text-slate-600">Recorded by {d.recorded_by ?? "staff"} {when(d.recorded_at)}</p>
          {d.reviewed_at ? <p className="mt-1"><span className="font-semibold">{d.review_decision === "confirmed" ? "Confirmed" : "Disputed"} by {d.reviewed_by ?? "staff"} {when(d.reviewed_at)}:</span> {d.review_note}</p>
            : d.recorded_by_id === context.userId ? <p className="mt-2 text-xs font-semibold text-amber-800">Waiting for a second person to confirm or dispute.</p>
            : <ReviewDrillForm id={d.id} />}
        </li>)}</ul>}
      {pages > 1 ? <nav aria-label="Pages" className="flex items-center gap-3 text-sm">
        {page > 1 ? <Link href={href({ page: page - 1 })} className="underline">Previous</Link> : null}<span>Page {page} of {pages}</span>
        {page < pages ? <Link href={href({ page: page + 1 })} className="underline">Next</Link> : null}</nav> : null}
    </>}
  </div>;
}
