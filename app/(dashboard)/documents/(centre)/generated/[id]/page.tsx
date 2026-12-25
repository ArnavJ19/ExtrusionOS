import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { ActionButton } from "@/components/modules/documents/controls";
import { DocumentBody } from "@/components/modules/documents/document-body";
import { DocumentEditor } from "@/components/modules/documents/document-editor";
import { Decision, LinkPaper, PrintBox, Scans } from "@/components/modules/documents/instance-actions";
import { ApplicableSop, Problem, StateBadge, card, departmentLabel, linkButton } from "@/components/modules/documents/parts";
import { getSessionContext } from "@/lib/auth";
import { EDITABLE_STATES, STATE_LABEL, istToday, when } from "@/lib/documents/presentation";
import { readDocuments } from "@/lib/documents/server";
import type { DocState } from "@/lib/documents/types";
import type { InstanceView, TypeView } from "@/lib/documents/views";

function Panel({ title, children, id }: { title: string; children: ReactNode; id: string }) { return <section aria-labelledby={id} className={`${card} space-y-3 p-4`}><h2 id={id} className="font-bold">{title}</h2>{children}</section>; }
const label = (s: string | null) => s ? STATE_LABEL[s as DocState] ?? s : "";

export default async function DocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params, context = await getSessionContext(); if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const read = await readDocuments<InstanceView>("instance", { id }); if (!read.ok) return <><PageHeader title="Document" backHref="/documents/generated" backLabel="Documents" /><Problem>{read.error}</Problem></>;
  const { instance: i, type, spec, content, missing, entries, anchor, history, changes, attachments, prints, revisions, printers, people, template } = read.data;
  const editable = EDITABLE_STATES.includes(i.state) && type.can_fill && type.route !== "none", contingency = i.mode === "contingency", unlinked = contingency && !i.paper_completed_at, finished = i.state === "approved" || (i.state === "verified" && type.route === "verify");
  const canPrint = !["cancelled", "rejected"].includes(i.state) && (type.can_fill || type.can_verify || type.class === "analysis"), pdf = `/api/pdf/documents?id=${i.id}`, printed = prints.some(p => p.state === "confirmed");
  const machines = unlinked && ["period", "shift"].includes(type.anchor) ? await readDocuments<TypeView>("type", { code: i.code }) : null;
  const step = i.state === "pending_verification" ? "verify" as const : i.state === "pending_approval" ? "approve" as const : null;
  const blocked = !step ? null : step === "verify" ? !type.can_verify ? "Waiting for someone who may verify this document." : i.is_submitter ? "You submitted this document, so someone else has to verify it." : null : !template.approved_at ? "The template is not approved yet, so this document cannot be given final approval." : !type.can_approve ? "Waiting for someone who may approve this document." : i.is_submitter || i.is_verifier ? "You already submitted or verified this document, so someone else has to approve it." : null;
  const source = missing.filter(m => m.kind === "source");
  return <div className="space-y-5">
    <PageHeader density="compact" title={`${i.number}${i.revision > 1 ? ` rev ${i.revision}` : ""}`} description={`${i.title}, ${departmentLabel(i.department)}`} backHref="/documents/generated" backLabel="Documents" status={<StateBadge state={i.state} />}
      actions={<><a className={linkButton} href={pdf} target="_blank" rel="noreferrer">Preview PDF</a><a className={linkButton} href={`${pdf}&dl=1`}>Download PDF</a><a className={linkButton} href={`${pdf}&format=xlsx`}>Excel</a><a className={linkButton} href={`${pdf}&format=csv`}>CSV</a></>} />
    {!i.template_approved ? <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><strong>Provisional.</strong> The template of {i.code} is not approved yet, so this does not count at a control gate.</p> : null}
    {i.superseded_by ? <p className="rounded-xl border border-neutral-300 bg-neutral-50 p-3 text-sm">A newer revision replaced this one. <Link className="font-bold underline" href={`/documents/generated/${i.superseded_by}`}>Open the current revision</Link></p> : null}
    {i.discrepancy ? <p role="alert" className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-900"><strong>Open discrepancy.</strong> {i.discrepancy_note ?? "It has not been described yet."}</p> : null}
    {i.failed.length && !["returned", "cancelled", "superseded"].includes(i.state) ? <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-900"><strong>A check failed.</strong> This document cannot open a control gate.<ul className="mt-1 list-disc pl-5">{i.failed.slice(0, 12).map(x => <li key={x}>{x}</li>)}</ul></div> : null}
    {i.state === "returned" ? <p className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-900"><strong>Returned for correction.</strong> {history.find(h => h.to === "returned")?.reason}</p> : null}
    <div className="grid gap-5 2xl:grid-cols-[minmax(0,1fr)_20rem]"><div className="min-w-0 space-y-5">
      {unlinked && type.can_fill ? <Panel id="h-link" title="Tie this paper form to its record"><LinkPaper id={i.id} type={type} machines={machines?.ok ? machines.data.machines : []} today={istToday()} /></Panel> : null}
      {step ? <Panel id="h-decide" title={step === "verify" ? "Verify" : "Approve"}><Decision id={i.id} step={step} blocked={blocked} /></Panel> : null}
      {source.length && EDITABLE_STATES.includes(i.state) ? <Panel id="h-missing" title="Missing from the ERP record"><ul className="list-disc pl-5 text-sm">{source.slice(0, 12).map(m => <li key={`${m.block}${m.field}`}>{m.section}: {m.label}</li>)}</ul>{anchor ? <Link className={linkButton} href={anchor.href}>Fill it in on {anchor.label} {i.label}</Link> : null}</Panel> : null}
      {editable && !unlinked ? <DocumentEditor id={i.id} version={i.row_version} spec={spec} content={content} entries={entries} missing={missing} returned={i.state === "returned"} /> : <DocumentBody spec={spec} content={content} entries={entries} />}
    </div>
    <aside className="space-y-4">
      <Panel id="h-facts" title="Details"><dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 text-sm">{([["For", anchor ? <Link key="a" className="font-semibold underline" href={anchor.href}>{i.label ? `${anchor.label} ${i.label}` : anchor.label}</Link> : i.label ?? "Not linked"], ["Template", `OEX-${i.code} rev ${template.revision}`], ["Created", `${when(i.created_at)}, ${i.automatic ? "automatic" : i.created_by}`], ["Assigned to", i.assigned_to], ["Due", when(i.due_at)], ["Submitted", i.submitted_by ? `${i.submitted_by}, ${when(i.submitted_at)}` : null], ["Verified", i.verified_by ? `${i.verified_by}, ${when(i.verified_at)}` : null], ["Approved", i.approved_by ? `${i.approved_by}, ${when(i.approved_at)}` : null], ["Amended because", i.amend_reason], ["Issued on paper to", i.paper_issued_to], ["Paper times", i.paper_completed_at ? `${when(i.paper_started_at)} to ${when(i.paper_completed_at)}` : null]] as [string, ReactNode][]).filter(([, v]) => v).map(([k, v]) => <div key={k} className="contents"><dt className="text-neutral-600">{k}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{v}</dd></div>)}</dl>
        {revisions.length > 1 ? <p className="text-sm">Revisions: {revisions.map(r => <Link key={r.id} className={`mr-2 underline ${r.id === i.id ? "font-bold" : ""}`} href={`/documents/generated/${r.id}`}>{r.revision}</Link>)}</p> : null}</Panel>
      <Panel id="h-sop" title="Applicable SOP"><ApplicableSop sops={content.sop ?? []} /></Panel>
      <Panel id="h-act" title="Actions"><div className="flex flex-wrap gap-2">
        {["generated", "draft"].includes(i.state) && type.can_fill && type.route !== "none" ? <ActionButton command="issue" payload={{ id: i.id }} label="Mark as issued" /> : null}
        {EDITABLE_STATES.includes(i.state) && type.can_fill && people.length ? <ActionButton command="assign" payload={{ id: i.id }} label="Assign" ask={[{ name: "user_id", label: "Person", options: people.map(p => [p.id, p.name]) }]} /> : null}
        {!["cancelled", "superseded", "archived"].includes(i.state) && (type.can_fill || type.can_verify) ? i.discrepancy ? type.can_verify ? <ActionButton command="discrepancy" payload={{ id: i.id, on: false }} label="Settle the discrepancy" ask={[{ name: "note", label: "How was it settled?" }]} /> : null : <ActionButton command="discrepancy" payload={{ id: i.id, on: true }} label="Report a discrepancy" ask={[{ name: "note", label: "What does not match?" }]} /> : null}
        {(finished || i.state === "archived") && type.can_fill && type.route !== "none" ? <ActionButton command="amend" then="open" payload={{ id: i.id }} label="Amend" ask={[{ name: "reason", label: "Why is it being amended?", minLength: 10 }]} /> : null}
        {i.state === "on_hold" && type.can_verify ? <ActionButton command="resume" payload={{ id: i.id }} label="Take off hold" /> : null}
        {!finished && !["archived", "superseded", "cancelled", "rejected", "on_hold", "verified"].includes(i.state) && type.can_verify ? <ActionButton command="hold" payload={{ id: i.id }} label="Put on hold" ask={[{ name: "reason", label: "Reason" }]} /> : null}
        {(finished || (type.route === "none" && ["generated", "issued"].includes(i.state))) && type.can_verify ? <ActionButton command="archive" payload={{ id: i.id }} label="Archive" /> : null}
        {!finished && !["archived", "superseded", "cancelled"].includes(i.state) && type.can_verify ? <ActionButton command="cancel" payload={{ id: i.id }} label="Cancel document" ask={[{ name: "reason", label: "Reason for cancelling" }]} /> : null}
        <Link className={linkButton} href={`/documents/reports/${i.code}`}>About {i.code}</Link></div></Panel>
      {canPrint ? <Panel id="h-print" title="Print"><PrintBox id={i.id} printers={printers} copies={type.copies} again={printed} />{prints.length ? <ul className="space-y-1 text-sm">{prints.map(p => <li key={p.id}>{when(p.at)}: {p.copies} {p.copies === 1 ? "copy" : "copies"} at {p.destination}, {p.state === "confirmed" ? "printed" : p.state === "opened" ? "opened, not confirmed" : p.state}{p.reprint ? ` (reprint: ${p.reason})` : ""}</li>)}</ul> : null}</Panel> : null}
      <Panel id="h-scan" title="Signed paper copy"><Scans id={i.id} companyId={context.companyId} items={attachments.map(a => ({ ...a, at: when(a.at) }))} open={type.can_fill && !["approved", "archived", "superseded", "cancelled", "rejected"].includes(i.state)} /></Panel>
      <Panel id="h-history" title="History"><ol className="space-y-2 text-sm">{history.map((h, n) => <li key={n}><span className="font-semibold">{label(h.to)}</span>, {h.by}<span className="block text-xs text-neutral-600">{when(h.at)}{h.reason ? `. ${h.reason}` : ""}</span></li>)}</ol></Panel>
      {changes.length ? <Panel id="h-changes" title="Changed values"><ol className="space-y-2 text-sm">{changes.map((c, n) => <li key={n}><span className="font-semibold">{c.label}</span>: {c.old ?? "empty"} to {c.new ?? "empty"}<span className="block text-xs text-neutral-600">{c.by}, {when(c.at)}{c.reason ? `. ${c.reason}` : ""}</span></li>)}</ol></Panel> : null}
    </aside></div>
  </div>;
}
