import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { DocumentApprove, DocumentPrepareForm } from "@/components/modules/quality/release";
import { getSessionContext } from "@/lib/auth";
import { qualityReleaseAction } from "@/lib/actions/quality-release";
import { DOCUMENT_KINDS, DOCUMENT_LABEL, documentPageSchema } from "@/lib/quality/release";
import { qualityInput, qualityLink } from "@/lib/quality/workstream";
import { createClient } from "@/lib/supabase/server";

const READERS = ["owner", "admin", "quality", "factory_manager", "production_manager", "sales_manager"];
const PREPARERS = ["owner", "admin", "quality", "factory_manager", "production_manager"];
const APPROVERS = ["owner", "admin", "quality"];
const STATUS_LABEL = { draft: "Draft — awaiting review", approved: "Approved (current)", superseded: "Superseded" } as const;

export default async function EngineeringDocumentsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const context = await getSessionContext();
  if (context.dealerId || !READERS.includes(context.role)) redirect("/quality");
  const sp = await searchParams;
  const kind = z.enum(DOCUMENT_KINDS).safeParse(sp.kind).data;
  const status = z.enum(["draft", "approved", "superseded"]).safeParse(sp.status).data;
  const page = Math.max(1, Math.min(1000, Number.parseInt(sp.page ?? "1", 10) || 1));
  const db = await createClient();
  const [list, profiles, customers] = await Promise.all([
    qualityReleaseAction({ command: "document.list", ...(kind ? { kind } : {}), ...(status ? { status } : {}), page }),
    PREPARERS.includes(context.role) ? db.from("aluminium_profiles").select("id,profile_code,profile_name").eq("company_id", context.companyId).order("profile_code").limit(500) : null,
    PREPARERS.includes(context.role) ? db.from("customers").select("id,company_name,customer_name").eq("company_id", context.companyId).eq("is_active", true).order("customer_name").limit(500) : null,
  ]);
  const data = list.success ? documentPageSchema.safeParse(list.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (p: number) => `/quality/engineering-documents?${new URLSearchParams({ ...(kind ? { kind } : {}), ...(status ? { status } : {}), page: String(p) })}`;

  return <div className="space-y-5">
    <PageHeader title="Engineering documents" description="Control plans, PFMEA, MSA, PPAP and first-article inspections: each revision, who prepared it and who reviewed it."
      backHref="/quality" backLabel="Quality" />
    <p className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">This register records which revision is current and that a second person reviewed it.
      It does not certify Omalco to IATF 16949, ISO 9001 or any customer standard, and it does not hold the document itself: record where the controlled copy is kept.</p>
    <form className="flex flex-wrap items-end gap-3">
      <label className="text-sm"><span className="form-label">Type</span><select name="kind" className={qualityInput} defaultValue={kind ?? ""}><option value="">All types</option>
        {DOCUMENT_KINDS.map((k) => <option key={k} value={k}>{DOCUMENT_LABEL[k]}</option>)}</select></label>
      <label className="text-sm"><span className="form-label">Status</span><select name="status" className={qualityInput} defaultValue={status ?? ""}><option value="">All</option>
        <option value="draft">Draft</option><option value="approved">Approved</option><option value="superseded">Superseded</option></select></label>
      <button type="submit" className="rounded-xl border px-4 py-2 text-sm font-bold">Filter</button>
    </form>
    {!list.success ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{list.error}</p>
      : !data?.rows.length ? <p className="text-sm text-slate-500">No document revision is registered{kind || status ? " for this filter" : ""}.</p>
      : <div className="overflow-x-auto rounded-3xl border border-slate-200 bg-white"><table className="w-full min-w-[48rem] text-left text-sm">
        <thead><tr className="text-xs uppercase text-slate-500"><th className="p-3">Document</th><th>Type</th><th>Scope</th><th>Status</th><th>Prepared / reviewed</th><th className="p-3">Review</th></tr></thead>
        <tbody>{data.rows.map((row) => <tr key={row.id} className="border-t align-top">
          <td className="p-3"><p className="font-semibold">{row.document_number} rev {row.revision}</p><p>{row.title}</p><p className="text-xs text-slate-500">{row.reference}</p></td>
          <td className="py-3">{DOCUMENT_LABEL[row.document_kind]}</td>
          <td className="py-3">{[row.profile, row.customer].filter(Boolean).join(" · ") || "General"}{row.customer_required ? <p className="text-xs font-semibold">Required by customer</p> : null}</td>
          <td className="py-3">{STATUS_LABEL[row.status]}</td>
          <td className="py-3"><p>{row.prepared_by}</p>{row.approved_by ? <p className="text-xs text-slate-500">Reviewed by {row.approved_by}: {row.approval_note}</p> : null}</td>
          <td className="p-3">{APPROVERS.includes(context.role) ? <DocumentApprove row={row} actorId={context.userId} /> : null}</td>
        </tr>)}</tbody></table></div>}
    {pages > 1 ? <nav className="flex gap-3 text-sm" aria-label="Document pages">
      {page > 1 ? <Link className={qualityLink} href={href(page - 1)}>Previous</Link> : null}<span>Page {page} of {pages}</span>
      {page < pages ? <Link className={qualityLink} href={href(page + 1)}>Next</Link> : null}</nav> : null}
    {PREPARERS.includes(context.role) ? <DocumentPrepareForm profiles={(profiles?.data ?? []).map((p) => ({ id: p.id, label: `${p.profile_code} ${p.profile_name ?? ""}`.trim() }))}
      customers={(customers?.data ?? []).map((c) => ({ id: c.id, name: c.company_name || c.customer_name }))} /> : null}
  </div>;
}
