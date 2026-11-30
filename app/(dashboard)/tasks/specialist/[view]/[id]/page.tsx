import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { SpecialistRecord } from "@/components/modules/specialist/record";
import { ConfirmTransferDocument, ReturnCustomerProfile } from "@/components/modules/inventory/warehouse-forms";
import { getSessionContext } from "@/lib/auth";
import { specialistAction } from "@/lib/actions/specialist";
import { SPECIALIST_VIEWS, canReadSpecialist, specialistDetailSchema, type SpecialistView } from "@/lib/workflow/specialist";
import { createClient } from "@/lib/supabase/server";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { customerMetalMonth, stockQuantity } from "@/lib/inventory/warehouse";

export default async function SpecialistDetailPage({ params, searchParams }: { params: Promise<{ view: string; id: string }>; searchParams: Promise<{ page?: string }> }) {
  const context = await getSessionContext(); const route = await params; const query = await searchParams;
  if (!Object.hasOwn(SPECIALIST_VIEWS, route.view) || !z.string().uuid().safeParse(route.id).success) redirect("/tasks/specialist");
  const view = route.view as SpecialistView;
  if (!canReadSpecialist(context.role, view)) redirect("/tasks/specialist");
  const page = Math.min(Math.max(Number.parseInt(query.page ?? "1", 10) || 1, 1), 100000);
  const result = await specialistAction({ command: "detail", view, id: route.id, page });
  const parsed = result.success ? specialistDetailSchema.safeParse(result.data) : null;
  const data = parsed?.success ? parsed.data : null; const pages = Math.max(1, Math.ceil((data?.event_count ?? 0) / 10));
  const historyHref = (next: number) => `/tasks/specialist/${view}/${route.id}?page=${next}`;
  return <div className="mx-auto max-w-4xl space-y-5"><PageHeader density="compact" title={SPECIALIST_VIEWS[view]} description="Current source position, the rule applied and retained change history." actions={<Link href={`/tasks/specialist/database?view=${view}`} className="rounded-xl border bg-white px-4 py-3 text-sm font-bold">View database</Link>} />
    {!data ? <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm font-semibold text-amber-950">{!result.success ? result.error : "The record could not be read. Reload to retry."}</p> : <>
      <SpecialistRecord key={`${view}:${route.id}:${data.as_of}`} view={view} detail={data} context={context} />
      {view === "transfers" && !context.dealerId ? <TransferDocuments id={route.id} canConfirm={["owner", "admin", "accounts"].includes(context.role)} /> : null}
      {view === "tolling" && !context.dealerId ? <CustomerMetalDocuments id={route.id} company={context.companyId} canReturn={["owner", "admin", "inventory_manager", "factory_manager"].includes(context.role)} /> : null}
      <section className="space-y-3 rounded-2xl border bg-white p-4"><h2 className="font-bold">Recorded history</h2>{data.events.length ? <ol className="space-y-4">{data.events.map(event => <li key={event.id} className="space-y-1 border-l-2 border-slate-200 pl-3"><p className="text-sm font-bold">{event.action.replaceAll(".", " ")} · {event.actor}</p><p className="break-words text-sm text-slate-700">{event.note}</p><p className="text-xs text-slate-500">{new Date(event.recorded_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST</p></li>)}</ol> : <p className="text-sm text-slate-600">No actions recorded on this page. Operational history remains in the source workflow.</p>}
        {pages > 1 ? <nav aria-label="History pages" className="flex flex-wrap justify-between gap-3 text-sm font-bold">{page > 1 ? <Link href={historyHref(page - 1)}>Previous history</Link> : <span />}<span>{page} of {pages}</span>{page < pages ? <Link href={historyHref(page + 1)}>Next history</Link> : <span />}</nav> : null}
      </section>
    </>}
  </div>;
}

async function TransferDocuments({ id, canConfirm }: { id: string; canConfirm: boolean }) {
  const db = await createClient();
  const { data } = await db.rpc("get_stock_transfer_document", { p_transfer: id });
  if (!data || !data.to_branch_id || data.from_branch_id === data.to_branch_id) return null;
  return <section className="space-y-3 rounded-2xl border bg-white p-4"><h2 className="font-bold">Inter-site transfer document</h2>
    {data.movement_document_ref ? <p className="text-sm text-slate-700">{data.movement_document_type?.replaceAll("_", " ") ?? "Document"} · {data.movement_document_ref}</p> :
      <p className="text-sm text-slate-700">An approved movement document is required before issue.</p>}
    {canConfirm && data.status === "requested" ? <ConfirmTransferDocument id={id} /> : null}
  </section>;
}

async function CustomerMetalDocuments({ id, company, canReturn }: { id: string; company: string; canReturn: boolean }) {
  const db = await createClient();
  const customer = await db.from("customers").select("id").eq("company_id", company).eq("id", id).maybeSingle();
  if (!customer.data) return null;
  const month = getBusinessDateBoundaries().today.slice(0, 7);
  const [jobs, summary] = await Promise.all([
    canReturn ? db.rpc("get_customer_metal_return_jobs", { p_customer: id }) : null,
    db.rpc("get_customer_metal_month", { p_customer: id, p_month: `${month}-01` }),
  ]);
  const statement = customerMetalMonth.safeParse(summary.data);
  const parsed = z.array(z.object({ id: z.string().uuid(), label: z.string() })).safeParse(jobs?.data);
  return <section className="space-y-4 rounded-2xl border bg-white p-4"><h2 className="font-bold">Customer metal documents</h2>
    {statement.success ? <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
      <div><dt className="text-slate-600">Received this month</dt><dd className="font-bold">{stockQuantity(statement.data.received_kg)}</dd></div>
      <div><dt className="text-slate-600">Profiles returned</dt><dd className="font-bold">{stockQuantity(statement.data.profile_returned_kg)}</dd></div>
      <div><dt className="text-slate-600">Process loss</dt><dd className="font-bold">{stockQuantity(statement.data.agreed_loss_kg)}</dd></div>
      <div><dt className="text-slate-600">Balance held</dt><dd className="font-bold">{stockQuantity(statement.data.closing_kg)}</dd></div>
    </dl> : null}
    <form action={`/api/pdf/customer-metal/${id}`} target="_blank" className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1 text-sm font-semibold">Statement month<input className="form-input" type="month" name="month" max={month} defaultValue={month} required /></label>
      <button className="min-h-10 rounded-xl border px-3 text-sm font-bold">Open statement PDF</button>
    </form>
    {canReturn && parsed.success && parsed.data.length ? <ReturnCustomerProfile customer={id} jobs={parsed.data} /> : null}
  </section>;
}
