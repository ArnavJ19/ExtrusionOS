import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { ActionButton, solid } from "@/components/modules/documents/controls";
import { GateRequest } from "@/components/modules/documents/gate-request";
import { InstanceTable, Pages, Problem, card, hrefWith } from "@/components/modules/documents/parts";
import { Badge } from "@/components/ui/badge";
import { readListParams } from "@/lib/documents/commands";
import { STATE_LABEL, when } from "@/lib/documents/presentation";
import { readDocuments } from "@/lib/documents/server";
import type { DocState } from "@/lib/documents/types";
import type { InstanceRow, OverrideView, Paged } from "@/lib/documents/views";

const PATH = "/documents/approvals", TABS: [string, string][] = [["decide", "I can decide"], ["verify", "To verify"], ["approve", "To approve"]];
export default async function ApprovalsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = readListParams(await searchParams), show = TABS.some(([k]) => k === params.show) ? params.show! : "decide";
  const [read, gates] = await Promise.all([readDocuments<Paged<InstanceRow>>("instances", { ...params, show, limit: 10 }), readDocuments<OverrideView>("overrides")]);
  return <div className="space-y-6">
    <PageHeader density="compact" title="Document approvals" description="Open a document to check its values before you decide. The person who filled it in cannot verify it." />
    <nav aria-label="Kind of decision" className="flex flex-wrap gap-2">{TABS.map(([k, l]) => <Link key={k} href={hrefWith(PATH, params, { show: k })} aria-current={k === show ? "page" : undefined} className={`inline-flex min-h-11 items-center rounded-xl border px-4 text-sm font-semibold ${k === show ? "border-neutral-900 bg-neutral-900 text-white" : "border-neutral-300 bg-white"}`}>{l}</Link>)}</nav>
    {!read.ok ? <Problem>{read.error}</Problem> : <><InstanceTable rows={read.data.items} />{read.data.total > 10 ? <Pages path={PATH} params={{ ...params, show }} total={read.data.total} /> : null}</>}
    <section aria-labelledby="h-gates" className="space-y-3"><h2 id="h-gates" className="text-lg font-bold">Requests to pass a control gate</h2><p className="max-w-3xl text-sm text-neutral-700">A gate stops a step until its documents are complete. If the work must go on, ask here. The owner, an administrator or the factory manager decides, and the request, the reason and the decision stay on record.</p>
      {!gates.ok ? <Problem>{gates.error}</Problem> : <>{gates.data.items.length ? <ul className="space-y-3">{gates.data.items.map(o => <li key={o.id} className={`${card} space-y-2 p-4 text-sm`}><div className="flex flex-wrap items-center gap-2"><strong>{o.gate}: {o.label}</strong><Badge value={o.state === "approved" ? "approved" : o.state === "refused" || o.state === "rejected" ? "rejected" : "pending"} label={o.state === "requested" ? "Waiting for a decision" : o.state[0].toUpperCase() + o.state.slice(1)} /></div><p>{o.reason}</p><p className="text-neutral-700">Asked by {o.by}, {when(o.at)}.{o.decided_by ? ` Decided by ${o.decided_by}: ${o.note ?? ""}` : ""}</p>
        {o.open.length ? <p>Not complete: {o.open.map(d => `${d.code} ${d.title}${d.state ? ` (${STATE_LABEL[d.state as DocState] ?? d.state})` : " (not created)"}`).join(", ")}</p> : null}
        {o.state === "requested" && gates.data.can_decide ? o.mine ? <p>You asked for this, so someone else has to decide.</p> : <div className="flex flex-wrap gap-2"><ActionButton command="override_decide" payload={{ id: o.id, accept: true }} label="Allow it once" className={solid} ask={[{ name: "note", label: "Why is it safe to go on?" }]} /><ActionButton command="override_decide" payload={{ id: o.id, accept: false }} label="Refuse" ask={[{ name: "note", label: "Reason" }]} /></div> : null}</li>)}</ul> : <p className={`${card} p-4 text-sm text-neutral-700`}>No requests.</p>}
        <details className={`${card} p-4`}><summary className="min-h-8 cursor-pointer font-semibold">Ask to pass a gate</summary><div className="mt-3"><GateRequest /></div></details></>}</section>
  </div>;
}
