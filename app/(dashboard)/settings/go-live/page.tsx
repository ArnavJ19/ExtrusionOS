import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { GoLiveEvidenceForm } from "@/components/modules/settings/go-live-evidence-form";
import { getSessionContext } from "@/lib/auth";
import { buildReadinessChecklist, goLiveReadinessSchema } from "@/lib/go-live/readiness";
import { createClient } from "@/lib/supabase/server";

const actionClass = "inline-flex min-h-10 items-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold hover:bg-slate-50";

export default async function GoLiveReadinessPage() {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin"].includes(context.role)) redirect("/dashboard");

  const db = await createClient();
  const result = await db.rpc("get_go_live_readiness");
  const snapshot = goLiveReadinessSchema.safeParse(result.data);

  return <div className="mx-auto max-w-5xl space-y-5">
    <PageHeader title="Go-live readiness" backHref="/settings" backLabel="Settings"
      description="Review company setup and record the checks completed during the factory pilot." />
    {result.error || !snapshot.success ? <div role="alert" className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950">
      <p>The readiness checklist could not be verified. Reload after checking the database connection and release.</p>
      <Link href="/settings/go-live" className={actionClass}>Reload checklist</Link>
    </div> : <ReadinessChecklist data={snapshot.data} canManageUsers={context.role === "owner"} />}
  </div>;
}

function ReadinessChecklist({ data, canManageUsers }: {
  data: Parameters<typeof buildReadinessChecklist>[0];
  canManageUsers: boolean;
}) {
  const { sections, complete, total, percent } = buildReadinessChecklist(data);

  return <>
    <section aria-label="Checklist progress" className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold text-slate-700">{complete} of {total} checks complete</p>
        <p className="text-3xl font-bold tabular-nums text-slate-950">{percent}%</p>
      </div>
      <progress aria-label="Go-live checks complete" value={complete} max={total} className="mt-2 h-2 w-full accent-orange" />
    </section>
    {sections.map(section => <section key={section.title} aria-label={section.title} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-4 py-3 sm:px-5">
        <h2 className="font-bold text-slate-950">{section.title}</h2>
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
              <h3 className="font-semibold text-slate-900">{check.label}</h3>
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
