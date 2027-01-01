import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { RecordGateResultForm, ReviewGateResultForm } from "@/components/modules/settings/acceptance-forms";
import { getSessionContext } from "@/lib/auth";
import { acceptanceAction } from "@/lib/actions/acceptance";
import {
  ACCEPTANCE_ROLES, BASIS_LABEL, GATE_GUIDANCE, GATE_KEYS, GATE_STATE_LABEL, TRACK_LABEL, acceptanceHistorySchema, acceptanceStatusSchema,
  currentRelease, type AcceptanceEvidence, type GateKey,
} from "@/lib/go-live/acceptance";
import { SHOW_INTERNAL_SCREENS } from "@/lib/internal-screens";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const OUTCOME = { passed: "Passed", failed: "Failed", not_applicable: "Not applicable" } as const;

// Phase 20 (§55): one gate. What it measures, its latest result and review, and every earlier result (10 a page).
export default async function GatePage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<{ page?: string }> }) {
  if (!SHOW_INTERNAL_SCREENS) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !(ACCEPTANCE_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const { key } = await params;
  if (!(GATE_KEYS as readonly string[]).includes(key)) notFound();
  const gateKey = key as GateKey;
  const page = Math.max(1, Math.min(1000, Number.parseInt((await searchParams).page ?? "1", 10) || 1));

  const [statusResult, historyResult] = await Promise.all([
    acceptanceAction({ command: "status", payload: {} }),
    acceptanceAction({ command: "history", payload: { gate_key: gateKey, page } }),
  ]);
  const status = statusResult.success ? acceptanceStatusSchema.safeParse(statusResult.data).data : undefined;
  const history = historyResult.success ? acceptanceHistorySchema.safeParse(historyResult.data).data : undefined;
  const gate = status?.gates.find((g) => g.key === gateKey);
  const guidance = (GATE_GUIDANCE as Record<string, string>)[gateKey];
  const latest = gate?.evidence ?? null;
  const pages = history ? Math.max(1, Math.ceil(history.total / 10)) : 1;

  return <div className="mx-auto max-w-4xl space-y-5">
    <PageHeader title={gate?.label ?? "Go-live gate"} backHref="/settings/go-live" backLabel="Go-live gates"
      description={gate ? `${TRACK_LABEL[gate.track]} · ${BASIS_LABEL[gate.basis]} · mandatory` : undefined} />
    {!statusResult.success ? <p role="alert" className={alert}>{statusResult.error}</p> : !gate ? <p role="alert" className={alert}>This gate could not be read. Refresh and retry.</p> : <>
      <section aria-labelledby="h-state" className={`rounded-2xl border p-4 ${gate.state === "passed" ? "border-emerald-200 bg-emerald-50" : "border-amber-300 bg-amber-50"}`}>
        <h2 id="h-state" className="font-bold">{GATE_STATE_LABEL[gate.state]}</h2>
        {gate.measured_detail ? <p className="mt-1 text-sm"><span className="font-semibold">Measured: </span>{gate.measured_detail}</p> : null}
        {gate.state !== "passed" && gate.blockers.length ? <ul className="mt-2 list-disc pl-5 text-sm">{gate.blockers.map((b) => <li key={b}>{b}</li>)}</ul> : null}
        {gate.href ? <Link href={gate.href} className="mt-2 inline-flex min-h-10 items-center text-sm font-semibold underline">Open the source records</Link> : null}
      </section>
      {guidance ? <section aria-labelledby="h-guide" className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">
        <h2 id="h-guide" className="font-bold">What the result must show</h2>
        <p className="mt-1 text-slate-700">{guidance}</p>
        {gate.release_bound ? <p className="mt-1 text-slate-700">The result names the commit it verified and counts only for the build that reports that commit.</p> : null}
        {gate.na_allowed ? <p className="mt-1 text-slate-700">This gate may be marked not applicable, with the reason, and a second person confirms it.</p> : null}
      </section> : <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-700">This gate is measured from the live records and takes no recorded result. Fix the source records to pass it.</p>}
      {latest ? <section aria-labelledby="h-latest" className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm">
        <h2 id="h-latest" className="font-bold">Latest result</h2>
        <Evidence row={latest} />
        {latest.reviewed_at ? null : latest.recorded_by_id === context.userId
          ? <p className="text-slate-700">Waiting for another owner or administrator to confirm or dispute it.</p>
          : <ReviewGateResultForm id={latest.id} />}
      </section> : null}
      {guidance ? <RecordGateResultForm gateKey={gateKey} previousId={latest?.id ?? null} today={status!.business_day}
        releaseBound={gate.release_bound} naAllowed={gate.na_allowed} release={currentRelease()} /> : null}
    </>}
    {guidance ? <section aria-labelledby="h-history" className="space-y-2">
      <h2 id="h-history" className="text-sm font-bold uppercase tracking-wide text-slate-600">All results ({history?.total ?? 0})</h2>
      {!historyResult.success ? <p role="alert" className={alert}>{historyResult.error}</p> : !history ? <p role="alert" className={alert}>Results could not be read.</p>
        : history.rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600">No result recorded yet.</p>
        : <ul className="space-y-2">{history.rows.map((row) => <li key={row.id} className="rounded-2xl border border-slate-200 bg-white p-4 text-sm"><Evidence row={row} /></li>)}</ul>}
      {pages > 1 ? <nav aria-label="Result pages" className="flex items-center gap-3 text-sm font-semibold">
        {page > 1 ? <Link href={`?page=${page - 1}`} className="underline">Newer</Link> : null}
        <span>Page {page} of {pages}</span>
        {page < pages ? <Link href={`?page=${page + 1}`} className="underline">Older</Link> : null}
      </nav> : null}
    </section> : null}
  </div>;
}

function Evidence({ row }: { row: AcceptanceEvidence }) {
  return <div className="space-y-1">
    <p><span className="font-semibold">{OUTCOME[row.outcome]}</span> · checked {row.checked_on} · recorded by {row.recorded_by ?? "an employee"} on {new Date(row.recorded_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}</p>
    <p className="break-words text-slate-700">{row.reference}</p>
    {row.release_ref ? <p className="font-mono text-xs text-slate-600">Commit {row.release_ref}</p> : null}
    {row.note ? <p className="text-slate-700">{row.note}</p> : null}
    <p className="text-slate-700">{row.reviewed_at
      ? `${row.review_decision === "confirmed" ? "Confirmed" : "Disputed"} by ${row.reviewed_by ?? "an employee"}: ${row.review_note}`
      : "Not yet reviewed by a second person."}</p>
  </div>;
}
