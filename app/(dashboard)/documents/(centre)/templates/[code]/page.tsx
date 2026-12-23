import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { ActionButton, solid, type AskField } from "@/components/modules/documents/controls";
import { Problem, card, linkButton } from "@/components/modules/documents/parts";
import { TemplateDesigner } from "@/components/modules/documents/template-designer";
import { Badge } from "@/components/ui/badge";
import { getSessionContext } from "@/lib/auth";
import { bindingsFor, compareSpecs } from "@/lib/documents/designer";
import { columnLabel, typeOfColumn } from "@/lib/documents/labels";
import { when } from "@/lib/documents/presentation";
import { readDocuments } from "@/lib/documents/server";
import type { TemplateView } from "@/lib/documents/views";

const STATE: Record<string, [string, string]> = { draft: ["draft", "Draft"], review: ["pending", "Waiting for approval"], approved: ["approved", "Approved"], retired: ["archived", "Retired"] };
export default async function TemplatePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params, context = await getSessionContext(); if (!/^[A-Z]{2,3}-\d{2}$/.test(code)) notFound(); if (!["owner", "admin"].includes(context.role)) redirect(`/documents/reports/${code}`);
  const read = await readDocuments<TemplateView>("template", { code }); if (!read.ok) return <><PageHeader title={code} backHref="/documents/templates" backLabel="Templates" /><Problem>{read.error}</Problem></>;
  const { type, versions, lists, datasets, calcs } = read.data, current = versions.find(v => v.state === "draft") ?? versions.find(v => v.state === "review") ?? versions.find(v => v.state === "approved") ?? versions[0];
  const labels = Object.fromEntries([...lists, ...datasets].flatMap(s => Object.entries(s.cols).map(([c, pg]) => [c, { label: columnLabel(c), type: typeOfColumn(c, pg) }])));
  const approve: AskField[] = [{ name: "note", label: "How was it reviewed?" }, ...(type.safety ? [{ name: "competent_name", label: "Competent person who checked it", minLength: 3 }, { name: "competent_qualification", label: "Their qualification or licence", minLength: 3 }, { name: "competent_on", label: "Date of their review", type: "date" as const }] : [])];
  return <div className="space-y-6"><PageHeader density="compact" title={`Template of ${type.title}`} description={code} backHref="/documents/templates" backLabel="Templates" actions={<><Link className={linkButton} href={`/documents/reports/${code}`}>Open {code}</Link><ActionButton command="type_set" payload={{ code, active: !type.active }} label={type.active ? "Switch this document off" : "Switch this document on"} /></>} />
    {type.safety ? <p className="rounded-2xl border border-red-300 bg-red-50 p-4 text-sm text-red-900"><strong>Safety-critical.</strong> Only a competent person can judge whether the checks are complete and right for your machines and the law. The document cannot be used until their review is recorded here.</p> : null}
    <section aria-labelledby="h-versions" className="space-y-2"><h2 id="h-versions" className="text-lg font-bold">Revisions</h2><ol className="space-y-3">{versions.map((v, n) => { const older = versions[n + 1], diff = older ? compareSpecs(older.spec, v.spec) : []; return <li key={v.id} className={`${card} space-y-2 p-4 text-sm`}><div className="flex flex-wrap items-center gap-2"><strong>Revision {v.revision}</strong><Badge value={STATE[v.state]?.[0] ?? v.state} label={STATE[v.state]?.[1] ?? v.state} /><span className="text-neutral-700">{v.documents} {v.documents === 1 ? "document uses" : "documents use"} it</span></div>
      <p>{v.note}</p><p className="text-neutral-700">Made {when(v.created_at)}{v.created_by ? ` by ${v.created_by}` : ", supplied with the system"}.{v.approved_at ? ` Approved ${when(v.approved_at)} by ${v.approved_by}: ${v.approval_note ?? ""}` : v.approval_note ? ` ${v.approval_note}` : ""}{v.competent_name ? ` Checked by ${v.competent_name}, ${v.competent_qualification}, ${when(v.competent_on)}.` : ""}</p>
      {older ? <details><summary className="min-h-8 cursor-pointer font-semibold">Compare with revision {older.revision}</summary><ul className="list-disc pl-5">{diff.length ? diff.map((d, i) => <li key={i}>{d}</li>) : <li>No difference</li>}</ul></details> : null}
      <div className="flex flex-wrap gap-2"><a className={linkButton} href={`/api/pdf/documents?code=${code}&version=${v.id}`} target="_blank" rel="noreferrer">Preview with test data</a>
        {v.state === "draft" ? <ActionButton command="template_submit" payload={{ id: v.id }} label="Send for approval" className={solid} /> : null}
        {v.state === "review" ? <><ActionButton command="template_approve" payload={{ id: v.id }} label="Approve" className={solid} ask={approve} /><ActionButton command="template_return" payload={{ id: v.id }} label="Return to draft" ask={[{ name: "note", label: "What has to change?" }]} /></> : null}
        {v.id !== current.id || v.state === "approved" ? <ActionButton command="template_copy" payload={{ id: v.id }} label="Make a new draft from this" /> : null}
        {v.state === "approved" ? <ActionButton command="template_retire" payload={{ id: v.id }} label="Retire" ask={[{ name: "note", label: "Why? No new document can be made final until another revision is approved." }]} /> : null}</div></li>; })}</ol></section>
    <section aria-labelledby="h-edit" className="space-y-2"><h2 id="h-edit" className="text-lg font-bold">Change the layout</h2><p className="text-sm text-neutral-700">Starts from revision {current.revision}. Documents already made keep the revision they were made with.</p><TemplateDesigner key={current.id + current.state} code={code} start={current.spec} bindings={bindingsFor(type.anchor, calcs)} lists={lists} datasets={datasets} labels={labels} /></section>
  </div>;
}
