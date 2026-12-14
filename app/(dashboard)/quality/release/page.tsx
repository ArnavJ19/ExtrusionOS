import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { DecisionView, DescendantsView, RestrictionOpenForm, RestrictionRowView } from "@/components/modules/quality/release";
import { getSessionContext } from "@/lib/auth";
import { qualityReleaseAction } from "@/lib/actions/quality-release";
import { MATERIAL_KINDS, concessionListSchema, decisionSchema, descendantsSchema, restrictionPageSchema } from "@/lib/quality/release";
import { qualityInput, qualityLink, traceLabels } from "@/lib/quality/workstream";
import { createClient } from "@/lib/supabase/server";

const READERS = ["owner", "admin", "quality", "factory_manager", "production_manager", "inventory_manager", "dispatch_manager", "sales_manager"];
const MANAGERS = ["owner", "admin", "quality", "factory_manager"];
const REQUESTERS = [...MANAGERS, "sales_manager", "dispatch_manager"];
const APPROVERS = ["owner", "admin", "quality"];
const DESCENDANT_READERS = ["owner", "admin", "quality", "factory_manager", "production_manager", "dispatch_manager"];

export default async function MaterialReleasePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const context = await getSessionContext();
  if (context.dealerId || !READERS.includes(context.role)) redirect("/quality");
  const sp = await searchParams;
  const kind = z.enum(MATERIAL_KINDS).safeParse(sp.kind).data;
  const id = z.string().guid().safeParse(sp.id).data;
  const customer = z.string().guid().safeParse(sp.customer).data;
  const state = sp.state === "all" ? "all" : "open";
  const page = Math.max(1, Math.min(1000, Number.parseInt(sp.page ?? "1", 10) || 1));
  const db = await createClient();
  const [customers, decision, descendants, restrictions, concessions] = await Promise.all([
    db.from("customers").select("id,company_name,customer_name").eq("company_id", context.companyId).eq("is_active", true).order("customer_name").limit(500),
    kind && id ? qualityReleaseAction({ command: "decision", kind, id, ...(customer ? { customer_id: customer } : {}) }) : null,
    kind && id && DESCENDANT_READERS.includes(context.role) ? qualityReleaseAction({ command: "descendants", kind, id }) : null,
    qualityReleaseAction({ command: "restriction.list", state, page }),
    qualityReleaseAction({ command: "concession.list" }),
  ]);
  const customerList = (customers.data ?? []).map((c) => ({ id: c.id, name: c.company_name || c.customer_name }));
  const decisionData = decision?.success ? decisionSchema.safeParse(decision.data).data : undefined;
  const descendantData = descendants?.success ? descendantsSchema.safeParse(descendants.data).data : undefined;
  const restrictionPage = restrictions.success ? restrictionPageSchema.safeParse(restrictions.data).data : undefined;
  const concessionRows = concessions.success ? concessionListSchema.safeParse(concessions.data).data ?? [] : [];
  const pages = restrictionPage ? Math.max(1, Math.ceil(restrictionPage.total / 10)) : 1;
  const href = (params: Record<string, string>) => `/quality/release?${new URLSearchParams(params)}`;

  return <div className="space-y-5">
    <PageHeader title="Material release" description="One decision per lot or bundle from every hold, restriction and concession that applies to it."
      backHref="/quality" backLabel="Quality" />
    <form className="flex flex-wrap items-end gap-3 rounded-3xl border border-slate-200 bg-white p-5">
      <label className="text-sm"><span className="form-label">Record type</span><select name="kind" className={qualityInput} defaultValue={kind ?? "stock"}>
        {MATERIAL_KINDS.map((k) => <option key={k} value={k}>{traceLabels[k] ?? k}</option>)}</select></label>
      <label className="min-w-72 flex-1 text-sm"><span className="form-label">Record ID</span><input name="id" className={qualityInput} defaultValue={id ?? ""} required
        placeholder="Open the record on the trace page and copy its ID" /></label>
      <label className="text-sm"><span className="form-label">For customer (optional)</span><select name="customer" className={qualityInput} defaultValue={customer ?? ""}>
        <option value="">Any customer</option>{customerList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <button type="submit" className="rounded-xl border px-4 py-2 text-sm font-bold">Check release</button>
      <Link href="/quality/trace" className={qualityLink}>Find a record on the trace page</Link>
    </form>
    {decision && !decision.success ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{decision.error}</p> : null}
    {decisionData ? <DecisionView decision={decisionData} /> : null}
    {descendantData ? <DescendantsView data={descendantData} /> : null}

    <section className="space-y-2 rounded-3xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">{state === "all" ? "All restrictions" : "Open restrictions"}</h2>
        <Link className={qualityLink} href={href({ state: state === "all" ? "open" : "all" })}>{state === "all" ? "Show open only" : "Show all, including lifted"}</Link>
      </div>
      {!restrictions.success ? <p role="alert" className="text-sm font-semibold text-amber-900">{restrictions.error}</p>
        : !restrictionPage?.rows.length ? <p className="text-sm text-slate-500">{state === "all" ? "No restriction has been opened." : "No restriction is open."}</p>
        : restrictionPage.rows.map((row) => <RestrictionRowView key={row.id} row={row} concessions={concessionRows.filter((c) => c.restriction_id === row.id)}
          customers={customerList} actorId={context.userId} canManage={MANAGERS.includes(context.role)} canRequest={REQUESTERS.includes(context.role)}
          canApprove={APPROVERS.includes(context.role)} />)}
      {pages > 1 ? <nav className="flex gap-3 text-sm" aria-label="Restriction pages">
        {page > 1 ? <Link className={qualityLink} href={href({ state, page: String(page - 1) })}>Previous</Link> : null}
        <span>Page {page} of {pages}</span>
        {page < pages ? <Link className={qualityLink} href={href({ state, page: String(page + 1) })}>Next</Link> : null}
      </nav> : null}
    </section>
    {MANAGERS.includes(context.role) ? <RestrictionOpenForm customers={customerList} subject={kind && id ? { kind, id } : undefined} /> : null}
  </div>;
}
