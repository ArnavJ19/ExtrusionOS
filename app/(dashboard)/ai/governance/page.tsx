import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { intelligenceAction } from "@/lib/actions/operational-intelligence";
import { GOVERNANCE_ROLES, freshness, governanceSchema } from "@/lib/intelligence/operational";

const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const when = (v: string | null) => v ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "never";

// Phase 12 §39: how the assistant is configured and used, that consequential proposals are decided by people, and the
// decisions no model may take with the deterministic control that holds each.
export default async function AiGovernancePage() {
  const context = await getSessionContext();
  if (context.dealerId || !(GOVERNANCE_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const result = await intelligenceAction({ command: "governance" });
  const g = result.success ? governanceSchema.safeParse(result.data).data : undefined;
  // Only whether a key is configured is shown, never the key.
  const visionConfigured = Boolean(process.env.NVIDIA_API_KEY && process.env.NVIDIA_DOCUMENT_VISION_MODEL);
  return <div className="space-y-5">
    <PageHeader title="AI governance" description="What the assistant may do, what it did, and the decisions that always stay with a named person."
      actions={<><Link href="/ai/factory-assistant" className="text-sm font-bold underline">Factory assistant</Link> <Link href="/insights/intelligence" className="text-sm font-bold underline">Operational intelligence</Link></>} />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !g ? <p role="alert" className={alert}>Governance could not be read. Refresh and retry.</p> : <>
      <p className="text-sm text-slate-600">Read {freshness(g.read_at)}.</p>
      <section className={`${box} space-y-2`} aria-labelledby="provider-heading">
        <h2 id="provider-heading" className="font-bold">Provider configuration</h2>
        <ul className="text-sm"><li>Assistant enabled for the company: <b>{g.provider.ai_enabled ? "yes" : "no"}</b></li>
          <li>External AI allowed: <b>{g.provider.allow_external_ai ? `yes (${g.provider.ai_provider ?? "no provider chosen"})` : "no"}</b></li>
          <li>Photo transcription model configured on the server: <b>{visionConfigured ? "yes" : "no"}</b></li></ul>
        <p className="text-xs text-slate-500">Changed in company settings by the owner. Without external AI, the assistant answers only from records with fixed rules.</p>
      </section>
      <section className={`${box} space-y-2`} aria-labelledby="usage-heading">
        <h2 id="usage-heading" className="font-bold">Assistant audit history, last 30 days</h2>
        <p className="text-sm">{g.assistant.requests_30d} factory assistant request(s), {g.assistant.failed_30d} failed, {g.assistant.external_30d} sent to an external model;
          {" "}{g.assistant.quotation_assistant_30d} quotation assistant request(s). Last request {when(g.assistant.last_at)}.</p>
        {g.assistant.by_mode.length ? <ul className="text-sm">{g.assistant.by_mode.map((m) => <li key={`${m.mode}:${m.provider}:${m.status}`}>{m.mode} · {m.provider} · {m.status}: {m.count}</li>)}</ul> : null}
      </section>
      <section className={`${box} space-y-2`} aria-labelledby="review-heading">
        <h2 id="review-heading" className="font-bold">Human review of proposals</h2>
        <p className="text-sm">{g.proposals.open} waiting · {g.proposals.accepted_30d} accepted and {g.proposals.rejected_30d} rejected in 30 days · {g.proposals.expired_or_stale_30d} expired or stale.</p>
        <p className={`text-sm font-semibold ${g.proposals.decided_without_person === 0 ? "text-emerald-800" : "text-rose-800"}`}>
          {g.proposals.decided_without_person === 0 ? "Every decided proposal names the person who decided it." : `${g.proposals.decided_without_person} decided proposal(s) have no person recorded.`}</p>
        <p className="text-sm">Scheduled checks: {g.jobs.runs_7d} run(s) in 7 days, {g.jobs.failed_7d} not successful, last {when(g.jobs.last_at)}.</p>
      </section>
      <section className={`${box} space-y-2`} aria-labelledby="protected-heading">
        <h2 id="protected-heading" className="font-bold">Decisions no model may take</h2>
        <ul className="divide-y text-sm">{g.protected_decisions.map((d) => <li key={d.decision} className="py-2"><b>{d.decision}</b>
          <span className={`ml-2 rounded-full px-2 text-xs font-bold ${d.in_place ? "bg-emerald-100 text-emerald-900" : "bg-rose-100 text-rose-900"}`}>{d.in_place ? "control in place" : "control missing"}</span>
          <p className="text-slate-600">{d.control}</p></li>)}</ul>
      </section>
      <section className={`${box} space-y-2`} aria-labelledby="safeguards-heading">
        <h2 id="safeguards-heading" className="font-bold">Safeguards</h2>
        <ul className="list-disc space-y-1 pl-5 text-sm">{g.safeguards.map((s) => <li key={s}>{s}</li>)}</ul>
      </section>
    </>}
  </div>;
}
