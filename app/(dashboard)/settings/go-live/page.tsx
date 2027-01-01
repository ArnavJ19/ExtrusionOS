import Link from "next/link";
import { redirect, notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { GoLiveEvidenceForm } from "@/components/modules/settings/go-live-evidence-form";
import { getSessionContext } from "@/lib/auth";
import { acceptanceAction } from "@/lib/actions/acceptance";
import { BASIS_LABEL, GATE_STATE_LABEL, acceptanceStatusSchema, groupGates, verdicts, type AcceptanceStatus, type GateState } from "@/lib/go-live/acceptance";
import { buildReadinessChecklist, goLiveReadinessSchema } from "@/lib/go-live/readiness";
import { createClient } from "@/lib/supabase/server";
import { SHOW_INTERNAL_SCREENS } from "@/lib/internal-screens";

const actionClass = "inline-flex min-h-10 items-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold hover:bg-slate-50";
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const BADGE: Record<GateState, string> = {
  failed: "bg-rose-600 text-white", open: "bg-amber-100 text-amber-900", awaiting_review: "bg-sky-100 text-sky-900", passed: "bg-emerald-100 text-emerald-900",
};

// Phase 20 (§55): every gate is mandatory. Software release (engineering) and factory acceptance are shown apart;
// production release needs both. The setup detail below supports the gates and does not decide release.
export default async function GoLiveReadinessPage() {
  if (!SHOW_INTERNAL_SCREENS) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin"].includes(context.role)) redirect("/dashboard");

  const [gates, setup] = await Promise.all([
    acceptanceAction({ command: "status", payload: {} }),
    (await createClient()).rpc("get_go_live_readiness"),
  ]);
  const status = gates.success ? acceptanceStatusSchema.safeParse(gates.data).data : undefined;
  const snapshot = goLiveReadinessSchema.safeParse(setup.data);

  return <div className="mx-auto max-w-5xl space-y-5">
    <PageHeader title="Go-live gates" backHref="/settings" backLabel="Settings"
      description="Mandatory gates for software release and factory acceptance. A gate passes only on live records or a result a second person confirmed." />
    {!gates.success ? <p role="alert" className={alert}>{gates.error}</p> : !status ? <p role="alert" className={alert}>The gates could not be read. Refresh and retry.</p> : <Gates status={status} />}
    <section id="walkthroughs" aria-labelledby="h-setup" className="space-y-3">
      <h2 id="h-setup" className="text-sm font-bold uppercase tracking-wide text-slate-600">Setup detail (supports the gates; does not decide release)</h2>
      {setup.error || !snapshot.success ? <div role="alert" className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950">
        <p>The setup checklist could not be verified. Reload after checking the database connection and release.</p>
        <Link href="/settings/go-live" className={actionClass}>Reload checklist</Link>
      </div> : <ReadinessChecklist data={snapshot.data} canManageUsers={context.role === "owner"} />}
    </section>
  </div>;
}

function Gates({ status }: { status: AcceptanceStatus }) {
  const v = verdicts(status);
  const card = (ok: boolean) => `rounded-2xl border p-4 ${ok ? "border-emerald-200 bg-emerald-50 text-emerald-950" : "border-amber-300 bg-amber-50 text-amber-950"}`;
  return <>
    <section aria-label="Release verdicts" className="grid gap-3 md:grid-cols-3">
      <div className={card(v.engineering.passed)}><h2 className="font-bold">Software release</h2>
        <p className="mt-1 text-sm">{v.engineering.passed ? "Every engineering gate passes for this build." : `${v.engineering.blocking} engineering gate(s) block release.`}</p></div>
      <div className={card(v.factory.passed)}><h2 className="font-bold">Factory acceptance</h2>
        <p className="mt-1 text-sm">{v.factory.passed ? "Every manufacturing, finance and factory gate passes." : `${v.factory.blocking} acceptance gate(s) open.`}</p></div>
      <div className={card(v.release.authorised)}><h2 className="font-bold">Production release</h2>
        <p className="mt-1 text-sm font-semibold">{v.release.authorised ? "Authorised: all gates pass." : `Not authorised: ${v.release.blocking} of ${status.gates.length} gates do not pass.`}</p></div>
    </section>
    {status.release_ref ? null : <p className={alert}>This build does not report its commit, so no engineering result can count for it. Deployed builds report it automatically.</p>}
    {groupGates(status.gates).map((group) => <section key={group.track} aria-labelledby={`h-${group.track}`} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-4 py-3 sm:px-5">
        <h2 id={`h-${group.track}`} className="font-bold text-slate-950">{group.label}</h2>
        <p className="text-sm font-semibold text-slate-700">{group.gates.filter((g) => g.state === "passed").length} of {group.gates.length} pass</p>
      </div>
      <ul className="divide-y divide-slate-100">{group.gates.map((g) => <li key={g.key} className="px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-56">
            <h3 className="font-semibold text-slate-900"><Link href={`/settings/go-live/gates/${g.key}`} className="hover:underline">{g.label}</Link></h3>
            <p className="mt-1 text-xs text-slate-500">{BASIS_LABEL[g.basis]}</p>
            {g.measured_detail ? <p className="mt-1 text-sm text-slate-700">{g.measured_detail}</p> : null}
            {g.blockers.length && g.state !== "passed" ? <ul className="mt-1 list-disc pl-5 text-sm text-slate-700">
              {g.blockers.filter((b) => b !== g.measured_detail).map((b) => <li key={b}>{b}</li>)}</ul> : null}
          </div>
          <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${BADGE[g.state]}`}>{GATE_STATE_LABEL[g.state]}</span>
        </div>
        <Link href={`/settings/go-live/gates/${g.key}`} className="mt-2 inline-flex min-h-10 items-center text-sm font-semibold text-orange hover:underline" aria-label={`Open gate ${g.label}`}>Open gate</Link>
      </li>)}</ul>
    </section>)}
  </>;
}

function ReadinessChecklist({ data, canManageUsers }: {
  data: Parameters<typeof buildReadinessChecklist>[0];
  canManageUsers: boolean;
}) {
  const { sections, complete, total } = buildReadinessChecklist(data);

  return <>
    <p className="text-sm text-slate-700">{complete} of {total} setup checks complete.</p>
    {sections.map(section => <section key={section.title} aria-label={section.title} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-4 py-3 sm:px-5">
        <h3 className="font-bold text-slate-950">{section.title}</h3>
        {section.title === "Access and training" ? <div className="flex flex-wrap gap-2">
          {canManageUsers ? <Link href="/settings/access" className={actionClass}>Staff access</Link> : null}
          <Link href="/tasks/practice" className={actionClass}>Open practice</Link>
          <Link href="/floor/adoption" className={actionClass}>Floor entry timing</Link>
        </div> : null}
      </div>
      <ul className="divide-y divide-slate-100">
        {section.checks.map(check => <li key={check.key} className="px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1 basis-56">
              <h4 className="font-semibold text-slate-900">{check.label}</h4>
              <p className="mt-1 text-sm text-slate-600">{check.description}</p>
            </div>
            <span className={check.ready ? "rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-800" : "rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-900"}>
              {check.ready ? "Complete" : "Open"}
            </span>
          </div>
          {check.evidence ? <p className="mt-2 break-words text-sm text-slate-700">
            <span className="font-semibold">{check.evidence.passed ? "Passed" : "Needs attention"}</span>
            {" · "}{check.evidence.checked_on}{" · "}{check.evidence.recorded_by || "Company reviewer"}{" · "}{check.evidence.reference}
          </p> : null}
          {check.href ? <Link href={check.href} className="mt-2 inline-flex min-h-10 items-center rounded text-sm font-semibold text-orange hover:underline" aria-label={`Open source for ${check.label}`}>Open source</Link> : null}
          {check.manual ? <GoLiveEvidenceForm key={check.evidence?.id ?? check.key} checkKey={check.key} label={check.label} today={data.business_day} previousId={check.evidence?.id ?? null} /> : null}
        </li>)}
      </ul>
    </section>)}
  </>;
}
