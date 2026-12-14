import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { ControlSettingsForm } from "@/components/modules/finance/commercial-control";
import { getSessionContext } from "@/lib/auth";
import { commercialControlAction } from "@/lib/actions/commercial-control";
import { AUTHORITY_TYPE_KEYS, COVERAGE_READERS, coverageSchema, historySchema, inr, settingsReadSchema } from "@/lib/finance/commercial-control";

const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const when = (v: string | null) => v ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—";
const words = (v: string) => v.replace(/_/g, " ");

// Phase 11 §36: where each of the 11 authority types is enforced, what is waiting past the escalation time, and every
// published version of a type's rules.
export default async function AuthorityCoveragePage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(COVERAGE_READERS as readonly string[]).includes(context.role)) redirect("/dashboard");
  const params = await searchParams;
  const type = (AUTHORITY_TYPE_KEYS as readonly string[]).includes(params.type ?? "") ? params.type as (typeof AUTHORITY_TYPE_KEYS)[number] : undefined;
  const [covResult, histResult, settingsResult] = await Promise.all([
    commercialControlAction({ command: "coverage" }), type ? commercialControlAction({ command: "policy.history", type }) : Promise.resolve(null),
    context.role === "owner" ? commercialControlAction({ command: "settings" }) : Promise.resolve(null),
  ]);
  const settings = settingsResult?.success ? settingsReadSchema.safeParse(settingsResult.data).data : undefined;
  const cov = covResult.success ? coverageSchema.safeParse(covResult.data).data : undefined;
  const hist = histResult?.success ? historySchema.safeParse(histResult.data).data : undefined;
  return <div className="space-y-5">
    <PageHeader title="Authority coverage" description="Every transaction type in the approval register, where it is enforced, approvals waiting past the escalation time, and the history of each type's rules."
      backHref="/settings/authority" backLabel="Approval authority" />
    {!covResult.success ? <p role="alert" className={alert}>{covResult.error}</p> : !cov ? <p role="alert" className={alert}>Coverage could not be read. Refresh and retry.</p> : <>
      <section className={`${box} space-y-3`} aria-labelledby="types-heading">
        <h2 id="types-heading" className="font-bold">Transaction types</h2>
        <div className="overflow-x-auto"><table className="w-full min-w-[48rem] text-left text-sm">
          <thead><tr className="text-xs uppercase text-slate-500"><th className="p-2">Type</th><th className="p-2">Enforced at</th><th className="p-2">Active rules</th>
            <th className="p-2">Approvals, 30 days</th><th className="p-2">Waiting for a second person</th><th className="p-2">Versions</th></tr></thead>
          <tbody>{cov.types.map((t) => <tr key={t.type} className="border-t">
            <td className="p-2 font-semibold">{t.label}</td><td className="p-2 text-slate-600">{t.enforced_at}{t.rules === 0 ? <span className="block text-xs text-slate-500">No rule: the built-in rule applies.</span> : null}</td>
            <td className="p-2">{t.rules}</td><td className="p-2">{t.approvals_30d}</td><td className="p-2">{t.awaiting_second}</td>
            <td className="p-2"><Link className="underline" href={`/settings/authority/coverage?type=${t.type}#history`}>{t.versions}</Link></td></tr>)}</tbody></table></div>
      </section>
      <section className={`${box} space-y-3`} aria-labelledby="esc-heading">
        <h2 id="esc-heading" className="font-bold">Waiting more than {cov.settings.escalate_after_hours} hours</h2>
        {cov.emergency_unreviewed > 0 ? <p className={alert}>{cov.emergency_unreviewed} emergency payment release(s) are not yet reviewed. <Link className="underline" href="/vendors/payment-releases?status=emergency">Review</Link></p> : null}
        {cov.escalated.length === 0 ? <p className="text-sm text-slate-600">Nothing is waiting past the escalation time.</p> : <ul className="divide-y text-sm">
          {cov.escalated.map((e) => <li key={`${e.kind}:${e.source_id}`} className="py-2"><span className="font-semibold">{words(e.kind)}</span> · {words(e.type)}
            {e.amount !== undefined && e.amount !== null ? ` · ${inr(e.amount)}` : ""} · since {when(e.since)}{e.first_approver ? ` · first approval by ${e.first_approver}` : ""}
            {e.requested_by ? ` · requested by ${e.requested_by}` : ""}</li>)}</ul>}
      </section>
      <section id="history" className={`${box} space-y-3`} aria-labelledby="hist-heading">
        <h2 id="hist-heading" className="font-bold">Policy history</h2>
        <nav aria-label="Choose a type" className="flex flex-wrap gap-2 text-sm">{cov.types.map((t) => <Link key={t.type} href={`/settings/authority/coverage?type=${t.type}#history`}
          className={`rounded-full border px-3 py-1 ${type === t.type ? "bg-slate-900 text-white" : "bg-white"}`}>{t.label}</Link>)}</nav>
        {!type ? <p className="text-sm text-slate-600">Choose a type to see every version of its rules.</p>
          : histResult && !histResult.success ? <p role="alert" className={alert}>{histResult.error}</p>
          : !hist || hist.versions.length === 0 ? <p className="text-sm text-slate-600">No rule has been published for this type.</p>
          : <ul className="divide-y text-sm">{hist.versions.map((v) => <li key={v.id} className="py-2">
            <p className="font-semibold">{inr(v.min_amount)} to {v.max_amount === null ? "any amount" : inr(v.max_amount)}: {v.approver_roles.map(words).join(", ")}
              {v.second_approver_from !== null ? `; a second person (${(v.second_approver_roles ?? v.approver_roles).map(words).join(", ")}) from ${inr(v.second_approver_from)}` : ""}
              <span className="ml-2 rounded-full bg-slate-100 px-2 text-xs">{v.active ? "in force" : "retired"}</span></p>
            <p className="text-slate-600">{v.reason} · published by {v.created_by ?? "—"} {when(v.created_at)}{v.retired_at ? ` · retired ${when(v.retired_at)}: ${v.retired_reason ?? ""}` : ""}</p></li>)}</ul>}
      </section>
      {settings ? <section className={`${box} space-y-3`} aria-labelledby="settings-heading">
        <h2 id="settings-heading" className="font-bold">Release validity, escalation and overhead</h2>
        <ControlSettingsForm settings={settings} />
      </section> : null}
    </>}
  </div>;
}
