import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { InstanceTable, Problem, card, departmentLabel, linkButton } from "@/components/modules/documents/parts";
import { getSessionContext } from "@/lib/auth";
import { readDocuments } from "@/lib/documents/server";
import { tradeContext } from "@/lib/trade/server";
import type { OverviewView } from "@/lib/documents/views";

const COUNTERS: [string, string, string][] = [
  ["to_complete", "Waiting to be completed", "/documents/pending"], ["to_verify", "Waiting for verification", "/documents/approvals?show=verify"], ["to_approve", "Waiting for approval", "/documents/approvals?show=approve"], ["overdue", "Overdue", "/documents/pending?show=overdue"],
  ["missing", "With items missing", "/documents/pending?show=missing"], ["discrepancies", "Open discrepancies", "/documents/generated?show=discrepancy"], ["to_print", "Waiting to print", "/documents/print-queue"], ["failed", "Could not be generated", "/documents/configuration#failures"], ["generated_today", "Generated today", "/documents/generated?show=today"], ["active_templates", "Approved templates in use", "/documents/templates?state=approved"]
];
const URGENT = ["overdue", "discrepancies", "failed"];

export default async function DocumentsOverviewPage() {
  const [context, read, trade] = await Promise.all([getSessionContext(), readDocuments<OverviewView>("overview"), tradeContext()]);
  if (!read.ok) return <><PageHeader title="Reports & documents" /><Problem>{read.error}</Problem></>;
  const { counters, departments, attention, recent } = read.data, boss = ["owner", "admin", "factory_manager"].includes(context.role);
  return <div className="space-y-6">
    <PageHeader title="Reports & documents" description="Forms, job cards, registers, tags and reports, filled from the ERP records." actions={<><Link href="/documents/library" className={linkButton}>Open the library</Link><Link href="/scan" className={linkButton}>Scan a document</Link>{trade.ok && trade.data.unit ? <Link href="/ims/reports" className={linkButton}>Dealer reports</Link> : null}</>} />
    {counters.templates_waiting ? <p className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"><strong>{counters.templates_waiting} templates are waiting for approval.</strong> Until a template is approved its documents print as provisional, are not created automatically and cannot be used at a control gate. {["owner", "admin"].includes(context.role) ? <Link href="/documents/templates?state=review" className="font-bold underline">Review templates</Link> : "The owner reviews them."}</p> : null}
    <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">{COUNTERS.map(([key, label, href]) => { const n = counters[key] ?? 0, body = <><span className={`block text-2xl font-bold tabular-nums ${n && URGENT.includes(key) ? "text-red-700" : ""}`}>{n}</span><span className="text-sm text-neutral-700">{label}</span></>; return <li key={key}>{key === "failed" && !boss ? <div className={`${card} h-full p-3`}>{body}</div> : <Link href={href} className={`${card} block h-full p-3 hover:border-neutral-400`}>{body}</Link>}</li>; })}</ul>
    <section aria-labelledby="h-attention" className="space-y-2"><h2 id="h-attention" className="text-lg font-bold">Needs your attention</h2>
      {attention.length ? <InstanceTable rows={attention} /> : <p className={`${card} p-4 text-sm text-neutral-700`}>Nothing is waiting for you.</p>}</section>
    <section aria-labelledby="h-dept" className="space-y-2"><h2 id="h-dept" className="text-lg font-bold">Departments</h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{departments.map(d => <li key={d.department}><Link href={`/documents/library?department=${d.department}`} className={`${card} block p-4 hover:border-neutral-400`}><span className="font-bold">{departmentLabel(d.department)}</span><span className="mt-1 block text-sm text-neutral-700">{d.types} documents, {d.approved} approved</span>{d.open ? <span className="mt-1 block text-sm font-semibold text-amber-900">{d.open} open</span> : null}</Link></li>)}</ul></section>
    <section aria-labelledby="h-recent" className="space-y-2"><h2 id="h-recent" className="text-lg font-bold">Recently created</h2>{recent.length ? <InstanceTable rows={recent} /> : <p className={`${card} p-4 text-sm text-neutral-700`}>No documents yet. Open the library, choose a document and pick the record it is for.</p>}</section>
  </div>;
}
