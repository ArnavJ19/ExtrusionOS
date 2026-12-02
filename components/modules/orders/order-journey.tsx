import Link from "next/link";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/server";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { entityLink } from "@/lib/entities/registry";
import { formatDate } from "@/lib/utils/format";
import { labelize, type SessionContext } from "@/types/app";
import { DetailRecordPages, detailPageRange, detailSectionHref, type DetailSearch } from "@/components/modules/shared/detail-record-pages";

type JourneyEvent = { type: string; id: string; date: string | null; title: string };
const empty = { data: [], error: null, count: null };
const sources = [
  { key: "stage", label: "Stage history", route: "/orders" },
  { key: "quote", label: "Quotation", route: "/quotes" },
  { key: "production_job", label: "Production jobs", route: "/production" },
  { key: "quality_inspection", label: "Inspections", route: "/quality" },
  { key: "dispatch", label: "Dispatches", route: "/dispatches" },
  { key: "invoice", label: "Invoices", route: "/invoices" },
  { key: "payment", label: "Receipts", route: "/payments" },
] as const;

export async function OrderJourney({ context, id, date, quoteId, search }: {
  context: SessionContext;
  id: string;
  date: string;
  quoteId?: string | null;
  search: DetailSearch;
}) {
  const supabase = await createClient();
  const company = context.companyId;
  const allows = (path: string) => hasRouteAccess(path, context.role);
  const visible = sources.filter(source => allows(source.route) && (source.key !== "quality_inspection" || allows("/production")));
  const selected = visible.find(source => source.key === search.journey);
  const includes = (key: typeof sources[number]["key"]) => (!selected || selected.key === key) && visible.some(source => source.key === key);
  const range = selected ? detailPageRange(search, "journeyPage") : { from: 0, to: 19 };
  const queryOptions = selected ? { count: "exact" as const } : undefined;
  const path = `/orders/${id}`;
  const anchor = "order-timeline";
  const scoped = <Projection extends string>(table: string, projection: Projection) => supabase.from(table).select(projection, queryOptions).eq("company_id", company);
  const [history, quote, jobs, inspections, dispatches, invoices, payments] = await Promise.all([
    includes("stage") ? scoped("order_stage_history", "id,stage,changed_at").eq("order_id", id)
      .order("changed_at", { ascending: false }).order("id").range(range.from, range.to) : empty,
    quoteId && includes("quote") ? scoped("quotes_authorized", "id,quote_number,quote_date").eq("id", quoteId)
      .is("deleted_at", null).range(range.from, range.to) : empty,
    includes("production_job") ? scoped("production_jobs", "id,job_number,created_at,status").eq("order_id", id)
      .order("created_at", { ascending: false }).order("id").range(range.from, range.to) : empty,
    includes("quality_inspection") ? scoped("quality_inspections", "id,batch_number,inspection_date,status,job:production_jobs!quality_inspections_production_job_id_fkey!inner(order_id,company_id)")
      .eq("job.order_id", id).eq("job.company_id", company).order("inspection_date", { ascending: false }).order("id").range(range.from, range.to) : empty,
    includes("dispatch") ? scoped("dispatches", "id,dispatch_number,dispatch_date,delivery_status").eq("order_id", id)
      .order("dispatch_date", { ascending: false, nullsFirst: false }).order("id").range(range.from, range.to) : empty,
    includes("invoice") ? scoped("invoices", "id,invoice_number,invoice_date,status").eq("order_id", id).is("deleted_at", null)
      .order("invoice_date", { ascending: false }).order("id").range(range.from, range.to) : empty,
    includes("payment") ? scoped("payments", "id,reference_number,payment_date,invoices!inner(order_id,company_id,deleted_at)")
      .eq("invoices.order_id", id).eq("invoices.company_id", company).is("invoices.deleted_at", null)
      .order("payment_date", { ascending: false }).order("id").range(range.from, range.to) : empty,
  ]);
  const results = { stage: history, quote, production_job: jobs, quality_inspection: inspections, dispatch: dispatches, invoice: invoices, payment: payments };
  const events: JourneyEvent[] = [
    ...(selected ? [] : [{ type: "order", id, date, title: "Order placed" }]),
    ...(history.data ?? []).map(row => ({ type: "stage", id: row.id, date: row.changed_at, title: labelize(row.stage) })),
    ...(quote.data ?? []).map(row => ({ type: "quote", id: row.id, date: row.quote_date, title: row.quote_number })),
    ...(jobs.data ?? []).map(row => ({ type: "production_job", id: row.id, date: row.created_at, title: `${row.job_number} · ${labelize(row.status)}` })),
    ...(inspections.data ?? []).map(row => ({ type: "quality_inspection", id: row.id, date: row.inspection_date, title: `${row.batch_number ?? "Inspection"} · ${labelize(row.status)}` })),
    ...(dispatches.data ?? []).map(row => ({ type: "dispatch", id: row.id, date: row.dispatch_date, title: `${row.dispatch_number ?? "Dispatch"} · ${labelize(row.delivery_status)}` })),
    ...(invoices.data ?? []).map(row => ({ type: "invoice", id: row.id, date: row.invoice_date, title: `${row.invoice_number ?? "Invoice"} · ${labelize(row.status)}` })),
    ...(payments.data ?? []).map(row => ({ type: "payment", id: row.id, date: row.payment_date, title: row.reference_number ?? "Payment recorded" })),
  ].sort((first, second) => (second.date ? Date.parse(second.date) : -Infinity) - (first.date ? Date.parse(first.date) : -Infinity) || first.type.localeCompare(second.type));
  const incomplete = Object.values(results).some(result => Boolean(result.error));
  return <Card id={anchor} className="scroll-mt-32"><CardHeader><h2 className="section-title">Order timeline</h2></CardHeader><CardContent>
    <nav aria-label="Order timeline sources" className="mb-3 flex flex-wrap gap-2">
      {[{ key: undefined, label: "Latest events" }, ...visible].map(source => (
        <Link key={source.label} href={detailSectionHref(path, { ...search, journey: source.key, journeyPage: undefined }, anchor)}
          aria-current={source.key === selected?.key ? "page" : undefined}
          className={`inline-flex min-h-11 items-center rounded-xl border px-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 ${source.key === selected?.key ? "bg-slate-950 text-white" : "bg-white text-slate-800"}`}>{source.label}</Link>
      ))}
    </nav>
    {incomplete ? <p role="status" className="mb-3 text-sm font-semibold text-amber-900">Some timeline sources could not be read. Refresh to retry.</p> : null}
    {events.length ? <ol className="divide-y" aria-label={selected?.label ?? "Latest order events"}>{events.slice(0, 20).map(event => {
      const link = entityLink(event.type, event.id);
      return <li key={`${event.type}:${event.id}`} className="grid gap-1 py-2 text-sm sm:grid-cols-[8rem_1fr]">
        {event.date ? <time className="font-medium text-slate-600" dateTime={event.date}>{formatDate(event.date)}</time> : <span className="text-slate-600">Date unavailable</span>}
        {link && allows(link.href) && event.type !== "order" ? <Link href={link.href} className="font-semibold underline">{event.title}</Link> : <span className="font-semibold">{event.title}</span>}
      </li>;
    })}</ol> : !incomplete ? <p className="py-2 text-sm text-slate-700">No records on this page.</p> : null}
    {selected ? <DetailRecordPages search={search} field="journeyPage" path={path} anchor={anchor} count={results[selected.key].count} label="timeline records" /> : null}
  </CardContent></Card>;
}
