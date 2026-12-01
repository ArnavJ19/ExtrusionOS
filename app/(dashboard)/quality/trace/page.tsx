import { randomUUID } from "node:crypto";
import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { QueryErrorNotice } from "@/components/ui/query-error-notice";
import { ConnectionHealth, QualityCard, QualityField, RecallRecord, ReworkSummary, TraceResults, VendorCustody } from "@/components/modules/quality/workstream-panels";
import { QualityMutationForm } from "@/components/modules/quality/workstream-form";
import { getSessionContext } from "@/lib/auth";
import { resolveScanAction } from "@/lib/actions/scan";
import type { QrEntityType } from "@/lib/qr/payload";
import { createClient } from "@/lib/supabase/server";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { formatDate } from "@/lib/utils/format";
import {
  certificateReady, custodyRead, custodyReaders, dataHealth, dispatchReport, drawingReaders, drawingRelease, monthlyTrace,
  qualityInput, qualityLink, recallDetail, recallList, recallReaders, statusLabel,
  reworkReport, traceKinds, traceLabels, tracePath, traceRead, traceReaders,
} from "@/lib/quality/workstream";

type Query = Record<string, string | string[] | undefined>;
const uuid = z.string().uuid();
const error = <QueryErrorNotice messages={["The quality records could not be loaded. Refresh and try again."]} />;
const reportReaders = ["owner", "admin", "quality", "factory_manager", "dispatch_manager", "accounts"];
const complaintRoles = ["owner", "admin", "quality", "factory_manager", "dispatch_manager"];
const reworkRoles = ["owner", "admin", "quality", "factory_manager", "production_manager"];
const traceScanKinds: Partial<Record<QrEntityType, string>> = {
  billet_batch: "legacy_lot", inventory_batch: "stock", production_job: "job",
  dispatch_package: "packed", dispatch: "dispatch",
};

function Pager({ page, total, query }: { page: number; total: number; query: URLSearchParams }) {
  const last = Math.max(1, Math.ceil(total / 10));
  if (last === 1 && page === 1) return null;
  return <nav aria-label="Results pages" className="flex flex-wrap items-center gap-5 text-sm">
    {page > 1 && <Link className={qualityLink} href={`${tracePath}?${new URLSearchParams({ ...Object.fromEntries(query), page: String(page - 1) })}`}>Previous</Link>}
    <span>Page {page} of {last}</span>
    {page < last && <Link className={qualityLink} href={`${tracePath}?${new URLSearchParams({ ...Object.fromEntries(query), page: String(page + 1) })}`}>Next</Link>}
  </nav>;
}

export default async function QualityTracePage({ searchParams }: { searchParams: Promise<Query> }) {
  const context = await getSessionContext();
  const query = await searchParams;
  const view = typeof query.view === "string" ? query.view : "trace";
  const role = context.role;
  const isOwner = ["owner", "admin"].includes(role);
  const allowed = view === "custody" ? custodyReaders.includes(role)
    : view === "recalls" ? recallReaders.includes(role)
    : view === "drawing" ? drawingReaders.includes(role)
    : view === "health" ? isOwner
    : view === "rework" ? reworkRoles.includes(role)
    : view === "complaint" ? complaintRoles.includes(role)
    : traceReaders.includes(role);
  if (context.dealerId || !allowed) redirect("/dashboard");
  const q = typeof query.q === "string" ? query.q.trim().slice(0, view === "trace" ? 180 : 120) : "";
  const kind = typeof query.kind === "string" && traceKinds.includes(query.kind) ? query.kind : "";
  const page = /^\d{1,5}$/.test(String(query.page)) ? Math.max(1, Math.min(Number(query.page), 10000)) : 1;
  const db = await createClient();
  const nav = [
    ...(traceReaders.includes(role) ? [{ key: "trace", title: "Material trace", url: tracePath }] : []),
    ...(recallReaders.includes(role) ? [{ key: "recalls", title: "Recalls", url: `${tracePath}?view=recalls` }] : []),
    ...(custodyReaders.includes(role) ? [{ key: "custody", title: "Vendor custody", url: `${tracePath}?view=custody` }] : []),
    ...(reworkRoles.includes(role) ? [{ key: "rework", title: "Rework report", url: `${tracePath}?view=rework` }] : []),
    ...(isOwner ? [{ key: "health", title: "Data health", url: `${tracePath}?view=health` }] : []),
  ];
  let content;
  if (view === "recalls") {
    const id = uuid.safeParse(query.id);
    const result = await db.rpc("get_quality_recalls", { ...(id.success ? { p_id: id.data } : {}), p_page: page, p_search: q });
    if (id.success) {
      const data = recallDetail.safeParse(result.data);
      content = data.success ? <RecallRecord data={data.data} canClose={isOwner || role === "quality"} /> :
        result.error ? error : <QualityCard title="Recall unavailable"><Link href={`${tracePath}?view=recalls`} className={qualityLink}>Return to recalls</Link></QualityCard>;
    } else {
      const data = recallList.safeParse(result.data);
      content = <>
        <Search view={view} q={q} />
        {data.success ? <>
          <QualityCard title="Recall register">
            <ul className="divide-y divide-slate-200 text-sm">
              {data.data.rows.map(row => <li key={row.id} className="py-3">
                <div className="flex flex-wrap justify-between gap-2">
                  <Link className={qualityLink} href={`${tracePath}?view=recalls&id=${row.id}`}>{row.label || traceLabels[row.source_kind]}</Link>
                  <span className={row.closed_at ? "text-slate-600" : "font-semibold text-red-800"}>{row.closed_at ? "Closed" : "On hold"} · {formatDate(row.opened_at)}</span>
                </div><p className="mt-1">{row.reason}</p>
              </li>)}
              {!data.data.rows.length && <li className="py-2">No recalls match this search.</li>}
            </ul>
          </QualityCard>
          <Pager page={page} total={data.data.total} query={new URLSearchParams({ view, q })} />
        </> : error}
      </>;
    }
  } else if (view === "custody") {
    const result = await db.rpc("get_finishing_vendor_custody", { p_page: page, p_search: q });
    const data = custodyRead.safeParse(result.data);
    content = <><Search view={view} q={q} />{data.success ? <>
      <VendorCustody data={data.data} canSetPolicy={isOwner} />
      <Pager page={page} total={data.data.total} query={new URLSearchParams({ view, q })} />
    </> : error}</>;
  } else if (view === "drawing") {
    const id = uuid.safeParse(query.id);
    if (!id.success) redirect(tracePath);
    const result = await db.rpc("get_quality_drawing_revision", { p_id: id.data });
    const parsed = drawingRelease.safeParse(result.data);
    const revision = parsed.success ? parsed.data : null;
    content = revision ? <>
      <QualityCard title={`${revision.number} / ${revision.revision}`}>
        <p className="mb-3 text-sm">{statusLabel(revision.state)}{revision.effective_at && ` · Effective ${formatDate(revision.effective_at)}`}
          {revision.approver && ` · Approved by ${revision.approver}`}</p>
        {revision.storage_path && <Link className={qualityLink} href={`/api/pdf/quality-trace/${id.data}?kind=drawing`}>Open retained drawing PDF</Link>}
      </QualityCard>
      <div className="grid gap-4 lg:grid-cols-2">
        <QualityCard title="Open orders affected"><ul className="space-y-2 text-sm">{revision.orders.map(row =>
          <li key={row.id}><Link className={qualityLink} href={`/orders/${row.id}`}>{row.order_number}</Link></li>)}
          {!revision.orders.length && <li>No open orders use this profile.</li>}</ul></QualityCard>
        <QualityCard title="Dies affected"><ul className="space-y-2 text-sm">{revision.dies.map(row =>
          <li key={row.id}><Link className={qualityLink} href={`/dies/${row.id}`}>{row.die_number}</Link></li>)}
          {!revision.dies.length && <li>No dies use this profile.</li>}</ul></QualityCard>
      </div>
    </> : error;
  } else if (view === "health") {
    const category = typeof query.category === "string" ? query.category.slice(0, 80) : "";
    const [snapshot, score] = await Promise.all([
      db.rpc("get_quality_data_health", { p_page: page, p_category: category }), db.rpc("get_quality_monthly_trace"),
    ]);
    const data = dataHealth.safeParse(snapshot.data);
    const trend = monthlyTrace.safeParse(score.data);
    content = data.success && trend.success ? <>
      <form action={tracePath} className="flex max-w-md flex-wrap items-end gap-2">
        <input type="hidden" name="view" value={view} />
        <QualityField label="Exception type"><select name="category" defaultValue={category} className={qualityInput}>
          <option value="">All exceptions</option><option value="job_order_line">Job to order line</option>
          <option value="stock_origin">Stock origin</option><option value="dispatch_inspection">Bundle inspection</option>
          <option value="invoice_packing">Invoice to packed line</option><option value="ledger_balance">Stock to ledger</option>
          <option value="soft_reference">Document references</option>
        </select></QualityField><SearchButton label="Filter" />
      </form>
      <ConnectionHealth data={data.data} trend={trend.data} />
      <Pager page={page} total={data.data.total} query={new URLSearchParams({ view, category })} />
    </> : error;
  } else if (view === "rework") {
    const month = typeof query.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(query.month) ? query.month : getBusinessDateBoundaries().today.slice(0, 7);
    const result = await db.rpc("get_quality_rework_report", { p_month: `${month}-01` });
    const rows = reworkReport.safeParse(result.data);
    content = <>
      <form action={tracePath} className="flex flex-wrap items-end gap-2"><input type="hidden" name="view" value={view} />
        <QualityField label="Report month"><input type="month" name="month" defaultValue={month} className={qualityInput} /></QualityField><SearchButton label="Show report" />
      </form>
      {rows.success ? <ReworkSummary rows={rows.data} /> : error}
    </>;
  } else if (view === "complaint") {
    const invoice = uuid.safeParse(query.invoice);
    if (!invoice.success) redirect(tracePath);
    const result = await db.rpc("get_quality_trace", { p_reference: invoice.data, p_kind: "invoice" });
    const data = traceRead.safeParse(result.data);
    const bundles = data.success ? data.data.nodes.filter(node => node.kind === "packed" && data.data.edges.some(edge =>
      (edge.parent_kind === "packed" && edge.parent_id === node.id) && edge.child_kind === "invoice" && edge.child_id === invoice.data)) : [];
    content = <QualityCard title="Record a complaint against an invoice bundle">
      {bundles.length ? <QualityMutationForm operation="complaint.log" label="Record complaint" ids={{ invoice: invoice.data, request: randomUUID() }}>
        <QualityField label="Packed bundle"><select name="bundle" className={qualityInput} required>{bundles.map(bundle =>
          <option key={bundle.id} value={bundle.id}>{bundle.label || bundle.id}</option>)}</select></QualityField>
        <QualityField label="Customer complaint"><textarea name="evidence" className={qualityInput} required minLength={10} maxLength={1000} /></QualityField>
      </QualityMutationForm> : <p className="text-sm">This invoice has no verified packed lines.</p>}
    </QualityCard>;
  } else {
    let scanError;
    let reference = q;
    let referenceKind = kind;
    if (/^EO\d*:/.test(q)) {
      const scan = await resolveScanAction(q);
      const scanKind = scan.ok ? traceScanKinds[scan.entityType] : null;
      if (scan.ok && scanKind && (!kind || kind === scanKind)) {
        reference = scan.entityId;
        referenceKind = scanKind;
      } else {
        scanError = scan.ok ? "Choose the record type printed on this material label." : scan.error;
      }
    }
    const result = reference && !scanError
      ? await db.rpc("get_quality_trace", { p_reference: reference, ...(referenceKind ? { p_kind: referenceKind } : {}) }) : null;
    const data = traceRead.safeParse(result?.data);
    const dispatch = data.success ? data.data.nodes.find(node => node.direction === "selected" && node.kind === "dispatch")?.id : null;
    const canReport = reportReaders.includes(role);
    const report = dispatch && canReport ? dispatchReport.safeParse((await db.rpc("get_quality_dispatch_report", { p_dispatch: dispatch })).data) : null;
    content = <><Search view="trace" q={q} kind={kind} />
      {scanError && <p role="alert" className="text-sm font-semibold text-red-800">{scanError}</p>}
      {result && (data.success ?
      <TraceResults data={data.data} canReport={canReport} canCertify={Boolean(report?.success && certificateReady(report.data))} canLogComplaint={complaintRoles.includes(role)} /> : error)}</>;
  }
  return <div className="space-y-5">
    <PageHeader title="Quality and Traceability" description="Follow material by its recorded keys, from charge and production through customer delivery." />
    <nav aria-label="Quality workspaces" className="flex flex-wrap gap-2">
      {nav.map(tab => <Link key={tab.key} href={tab.url} aria-current={tab.key === view ? "page" : undefined}
        className={`rounded-lg border px-4 py-2 text-sm font-semibold ${tab.key === view ? "border-charcoal bg-charcoal text-white" : "border-slate-200 bg-white text-slate-700 hover:border-orange"}`}>{tab.title}</Link>)}
    </nav>
    {content}
  </div>;
}

function SearchButton({ label }: { label: string }) {
  return <button type="submit" className="min-h-10 rounded-lg bg-charcoal px-4 py-2 text-sm font-semibold text-white">{label}</button>;
}

function Search({ view, q, kind = "" }: { view: string; q: string; kind?: string }) {
  return <form action={tracePath} className="grid items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
    {view !== "trace" && <input type="hidden" name="view" value={view} />}
    <QualityField label={view === "trace" ? "Scan or enter an identifier" : view === "custody" ? "Find vendor, challan or shade" : "Find a recall"}>
      <input name="q" className={qualityInput} defaultValue={q} maxLength={view === "trace" ? 180 : 120}
        placeholder={view === "trace" ? "Bundle, job, heat or invoice number" : undefined} />
    </QualityField>
    {view === "trace" && <QualityField label="Record type"><select name="kind" defaultValue={kind} className={qualityInput}>
      <option value="">Any record type</option>{traceKinds.map(key => <option key={key} value={key}>{traceLabels[key]}</option>)}
    </select></QualityField>}
    <SearchButton label={view === "trace" ? "Trace material" : "Search"} />
  </form>;
}
