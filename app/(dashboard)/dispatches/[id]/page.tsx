import { RecordMedia } from "@/components/modules/floor/media-capture";
import { RecordFollow } from "@/components/modules/notifications/record-follow";
import { DocumentWeighingPanel } from "@/components/modules/dispatches/document-weighing";
import { CustomerConfirmationPanel } from "@/components/modules/dispatches/customer-confirmation-panel";
import { ShipmentEvidenceForm } from "@/components/modules/dispatches/shipment-evidence-form";
import { shipmentKinds } from "@/lib/dispatches/shipment-evidence";
import { approveDispatchWeighingAction } from "@/lib/actions/dispatch-weighing";
import { DOCUMENT_WEIGH_APPROVERS, DOCUMENT_WEIGH_ROLES, documentWeighingSchema } from "@/lib/dispatches/weighing";
import { homeWorkHref } from "@/lib/navigation/home-work";
import { DispatchWeightsPanel } from "@/components/modules/fs-batch4/weight-basis";
import { ConversionBillingPanel } from "@/components/modules/inventory/stock-financial-panels";
import { WEIGHT_DISPATCH_ROLES as WEIGHT_POLICY_DISPATCH_ROLES } from "@/lib/fs-batch4/commands";
import { RecordHistory } from "@/components/modules/fs-batch4/record-history";
import { EditingPresence, LiveRefresh } from "@/components/modules/intelligence/live";
import { canFollow } from "@/lib/workflow/subscriptions";
import { WorkRequirementsPanel } from "@/components/modules/orders/work-requirements-panel";
import { RecordDetailClient } from "@/components/modules/operations/record-detail-client";
import { DispatchDeliveryWorkflow } from "@/components/modules/dispatch-delivery-workflow";
import { DispatchCreditNoteClient } from "@/components/modules/dispatch-credit-note-client";
import { CustomerRefundForm } from "@/components/modules/financials/customer-refund-form";
import { ErpControlPanel } from "@/components/modules/erp-control-panel";
import { dispatchControls } from "@/lib/workflow/erp-control-panels";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatWeight } from "@/lib/utils/format";
import { DispatchPackingPanel } from "@/components/modules/dispatches/dispatch-packing-panel";
import { DispatchHeatTrace } from "@/components/modules/dispatches/dispatch-heat-trace";
import { manifestPage } from "@/lib/dispatches/manifest";
import { canLoadDispatch } from "@/lib/dispatches/loading-gate";
import { getReservationLedgerOptions, loadDispatchReservationLedgerPage, type DispatchReservationLedgerPage } from "@/lib/inventory/reservation-ledger";
import { redirect } from "next/navigation";
import { DealerSupplyPanel } from "@/components/modules/dispatches/dealer-supply";
import Link from "next/link";
import { OrderDeliveryContext } from "@/components/modules/dispatches/order-delivery-context";
import { RelatedWorkPanel } from "@/components/modules/home-work/related-work-panel";
import { CopySummaryButton, OrderStatusLinkPanel } from "@/components/modules/dispatch-autopilot/share";
import { FreightPanel } from "@/components/modules/dispatch-autopilot/freight";
import { DISPATCH_FLOOR_ROLES, FREIGHT_ROLES, SHARE_ROLES, canInternalSummary, canSummarise } from "@/lib/dispatch-autopilot/commands";
import { qualityLink, traceHref, traceReaders } from "@/lib/quality/workstream";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import { Suspense } from "react";

export default async function DispatchDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const context = await getSessionContext();
  if (!can(context.role, "read", "dispatches")) redirect("/dashboard");
  const canUpdate = can(context.role, "update", "dispatches");
  const query = await searchParams ?? {};
  const reservationPage = getReservationLedgerOptions({ page: query.reservationPage }).page;
  return <div className="space-y-6">
    {/* FS-36: who else has this dispatch open, and a refresh when it changes. */}
    {!context.dealerId ? <div className="flex flex-wrap items-center justify-between gap-2"><EditingPresence recordKey={`dispatch:${id}`} me={{ id: context.userId, name: context.fullName ?? "Employee" }} /><LiveRefresh name={`dispatch-${id}`} tables={["dispatches"]} /></div> : null}
    <RecordDetailClient moduleKey="dispatches" context={context} recordId={id} canEdit={false} headerLinks={<>
      {!context.dealerId && ["owner","admin","inventory_manager","dispatch_manager","accounts"].includes(context.role) ? <Link href={`/dispatches/${id}/returns`} className="inline-flex min-h-11 items-center rounded-xl border border-neutral-200 bg-white px-4 text-sm font-semibold hover:bg-neutral-50">Receive and inspect a connected return</Link> : null}
      {!context.dealerId && ["owner","admin","dispatch_manager","inventory_manager","factory_manager","accounts"].includes(context.role) ? <Link href={`/tasks/changes?source_type=dispatch&source_id=${id}`} className="inline-flex min-h-11 items-center rounded-xl border border-neutral-200 bg-white px-4 text-sm font-semibold hover:bg-neutral-50">Reconcile this dispatch boundary</Link> : null}
    </>} />
    {!context.dealerId && traceReaders.includes(context.role) && <Link href={traceHref(id, "dispatch")} className={qualityLink}>Trace the packed shipment</Link>}
    <DispatchPartyPanel dispatchId={id} />
    {!context.dealerId ? <WorkRequirementsPanel companyId={context.companyId} role={context.role} stage="dispatch" source={{ type: "dispatch", id }} /> : null}
    {!context.dealerId && canFollow(context.role, "dispatch") ? <RecordFollow entityType="dispatch" entityId={id} /> : null}
    <div id="delivery-history"><DispatchDeliveryPanel dispatchId={id} canUpdate={canUpdate} /></div>
    {!context.dealerId ? <div className="flex flex-wrap gap-3 text-sm font-semibold">
      <a className="underline" href={`/api/pdf/shipment/${id}?document=packing-list`}>Print packing list</a>
      <a className="underline" href={`/api/pdf/challan/${id}`}>Print delivery challan</a>
      <a className="underline" href={`/api/pdf/shipment/${id}`}>Print shipment documents</a>
    </div> : null}
    {!context.dealerId && [...DISPATCH_FLOOR_ROLES,"accounts","quality"].some(role => role === context.role)
      ? <DispatchEvidence companyId={context.companyId} dispatchId={id} /> : null}
    <Suspense fallback={<p role="status">Loading the bundle manifest...</p>}>
      <DispatchPackingPanel dispatchId={id} page={manifestPage(query.manifestPage)} selectedBundle={query.bundle} reservationPage={reservationPage} />
    </Suspense>
    {!context.dealerId && (WEIGHT_POLICY_DISPATCH_ROLES as readonly string[]).includes(context.role) ? <DispatchWeightsPanel dispatchId={id} /> : null}
    {!context.dealerId && DOCUMENT_WEIGH_ROLES.includes(context.role) ? <DispatchWeighing dispatchId={id} role={context.role} /> : null}
    {!context.dealerId && ["owner", "admin", "accounts"].includes(context.role) ? <ConversionBillingPanel dispatch={id} /> : null}
    {!context.dealerId && ["owner", "admin", "factory_manager", "inventory_manager", "dispatch_manager", "dispatch", "viewer"].includes(context.role)
      ? <Suspense fallback={<p role="status">Loading bundle trace coverage...</p>}><DispatchHeatTrace dispatchId={id} page={manifestPage(query.tracePage)} /></Suspense> : null}
    {!context.dealerId && ["owner","admin","factory_manager","dispatch_manager","dispatch","inventory_manager","accounts","viewer"].includes(context.role)
      ? <Link href={`/production/metal-balance?stage=dispatch&id=${id}`} className="inline-block text-sm font-semibold underline">Review packed and weighbridge weights</Link> : null}
    <DispatchReservationPanel dispatchId={id} page={reservationPage} />
    <DispatchControlsPanel dispatchId={id} />
    <DispatchCreditNotePanel dispatchId={id} />
    {canSummarise("dispatch", context.role, Boolean(context.dealerId)) ? <CopySummaryButton kind="dispatch" id={id} canInternal={canInternalSummary("dispatch", context.role, Boolean(context.dealerId))} /> : null}
    {!context.dealerId ? <DispatchCustomerReceipt companyId={context.companyId} dispatchId={id} role={context.role} /> : null}
    {!context.dealerId && (FREIGHT_ROLES as readonly string[]).includes(context.role) ? <FreightPanel kind="dispatch" id={id} today={getBusinessDateBoundaries().today} /> : null}
    {!context.dealerId ? <RelatedWorkPanel kind="dispatch" id={id} role={context.role} /> : null}
      {!context.dealerId ? <RecordMedia parentKind="dispatch" parentId={id} /> : null}
    {!context.dealerId ? <RecordHistory entityType="dispatch" entityId={id} /> : null}
  </div>;
}

async function DispatchPartyPanel({ dispatchId }: { dispatchId: string }) {
  const context = await getSessionContext(), client = await createClient();
  const result = await client.from("dispatches").select("order_id").eq("company_id", context.companyId).eq("id", dispatchId).maybeSingle();
  return result.data?.order_id ? <>{!context.dealerId ? <DealerSupplyPanel orderId={result.data.order_id} dispatchId={dispatchId} /> : null}<OrderDeliveryContext orderId={result.data.order_id} dispatchId={dispatchId} /></> : null;
}

async function DispatchControlsPanel({ dispatchId }: { dispatchId: string }) {
  const context = await getSessionContext();
  const supabase = await createClient();
  const [dispatchResult, invoiceResult] = await Promise.all([
    supabase.from("dispatches").select("id, delivery_status").eq("company_id", context.companyId).eq("id", dispatchId).maybeSingle(),
    supabase.from("invoices").select("id").eq("company_id", context.companyId).eq("dispatch_id", dispatchId).not("status", "in", "(cancelled,draft)").maybeSingle()
  ]);
  if (dispatchResult.error || !dispatchResult.data) return null;
  const actions = await dispatchControls(supabase, context, dispatchResult.data, Boolean(invoiceResult.data));
  return <ErpControlPanel title="Shipment corrections and returns" description="Audited amendments, return dispositions and partial credit notes." actions={actions} />;
}

async function DispatchCreditNotePanel({ dispatchId }: { dispatchId: string }) {
  const context = await getSessionContext();
  if (!can(context.role, "read", "financials")) return null;
  const supabase = await createClient();
  const [dispatchResult, invoiceResult, creditResult] = await Promise.all([
    supabase.from("dispatches").select("delivery_status").eq("company_id", context.companyId).eq("id", dispatchId).maybeSingle(),
    supabase.from("invoices").select("id, invoice_number, grand_total, amount_paid, credited_amount, customer_credit_due, status").eq("company_id", context.companyId).eq("dispatch_id", dispatchId).neq("status", "cancelled").maybeSingle(),
    supabase.from("credit_notes").select("id, credit_note_number, grand_total, status, reason, reversal_reason").eq("company_id", context.companyId).eq("dispatch_id", dispatchId).order("created_at", { ascending: false }).limit(1).maybeSingle()
  ]);
  if (dispatchResult.error || !dispatchResult.data) return null;
  const invoice = invoiceResult.data;
  const creditNote = creditResult.data;
  const canManage = can(context.role, "create", "financials");
  return <div className="space-y-4">
    <DispatchCreditNoteClient dispatchId={dispatchId} deliveryStatus={dispatchResult.data.delivery_status} invoice={(invoice ?? null) as any} creditNote={(creditNote ?? null) as any} canManage={canManage} />
    {canManage && invoice && Number(invoice.customer_credit_due ?? 0) > 0 ? <CustomerRefundForm invoiceId={invoice.id} creditDue={Number(invoice.customer_credit_due)}
      creditNoteId={creditNote?.status === "issued" ? creditNote.id : null} today={getBusinessDateBoundaries().today} /> : null}
  </div>;
}

async function DispatchDeliveryPanel({ dispatchId, canUpdate }: { dispatchId: string; canUpdate: boolean }) {
  const context = await getSessionContext();
  const supabase = await createClient();
  const [dispatchResult, historyResult] = await Promise.all([
    supabase
      .from("dispatches")
      .select("id, dispatch_number, delivery_status, proof_of_delivery_url, remarks, last_status_changed_at, delivered_at, total_weight_kg, number_of_bundles")
      .eq("company_id", context.companyId)
      .eq("id", dispatchId)
      .maybeSingle(),
    supabase
      .from("dispatch_status_history")
      .select("id, from_status, to_status, changed_at, remarks")
      .eq("company_id", context.companyId)
      .eq("dispatch_id", dispatchId)
      .order("changed_at", { ascending: false })
      .limit(12)
  ]);
  if (dispatchResult.error || !dispatchResult.data) return null;
  if (dispatchResult.data.delivery_status === "pending") {
    return canLoadDispatch(context.role, context.dealerId) ?
      <Link href={`/dispatches/${dispatchId}/load`} className="inline-flex rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white">Open loading gate</Link> :
      <p className="text-sm text-slate-600">This dispatch is awaiting loading and gate release.</p>;
  }

  return <div className="space-y-3">
    {canLoadDispatch(context.role, context.dealerId) ?
      <Link href={`/dispatches/${dispatchId}/load`} className="inline-block text-sm font-semibold underline">View loading and weighbridge record</Link> : null}
    <DispatchDeliveryWorkflow
      dispatch={dispatchResult.data as any}
      history={(historyResult.data ?? []) as any}
      canUpdate={canUpdate}
    />
  </div>;
}

async function DispatchCustomerReceipt({ companyId, dispatchId, role }: { companyId: string; dispatchId: string; role: string }) {
  const db = await createClient();
  const { data } = await db.from("dispatches").select("order_id,delivery_status").eq("company_id", companyId).eq("id", dispatchId).maybeSingle();
  return <>
    <CustomerConfirmationPanel kind="delivery" id={dispatchId} role={role}
      ready={["in_transit", "delivered"].includes(data?.delivery_status ?? "")} />
    {data?.order_id && SHARE_ROLES.some(allowed => role === allowed) ? <OrderStatusLinkPanel orderId={data.order_id} /> : null}
  </>;
}

async function DispatchEvidence({ companyId, dispatchId }: { companyId: string; dispatchId: string }) {
  const db = await createClient();
  const [dispatch, evidence] = await Promise.all([
    db.from("dispatches").select("delivery_status").eq("company_id", companyId).eq("id", dispatchId).maybeSingle(),
    db.from("shipment_evidence").select("id,kind,uploaded_at").eq("company_id", companyId).eq("dispatch_id", dispatchId).order("uploaded_at"),
  ]);
  if (!dispatch.data || !["dispatched","in_transit","delivered"].includes(dispatch.data.delivery_status)) return null;
  return <Card id="shipment-evidence"><CardHeader><h2 className="font-bold">Shipment evidence</h2></CardHeader><CardContent>
    {evidence.error ? <p role="alert" className="text-sm">Attachments could not be loaded.</p> : evidence.data?.length
      ? <ul className="space-y-1">{evidence.data.map((file: { id: string; kind: keyof typeof shipmentKinds }) => <li className="text-sm" key={file.id}>
        <a className="font-semibold underline" href={`/api/dispatch-evidence/${dispatchId}?file=${file.id}`}>{shipmentKinds[file.kind]}</a>
      </li>)}</ul>
      : <p className="text-sm">No shipment evidence attached.</p>}
    <ShipmentEvidenceForm dispatchId={dispatchId} canAddPhoto={dispatch.data.delivery_status === "dispatched"} />
  </CardContent></Card>;
}

async function DispatchWeighing({ dispatchId, role }: { dispatchId: string; role: string }) {
  const db = await createClient();
  const result = await db.rpc("fs_document_weighing", { p_kind: "dispatch", p_document_id: dispatchId });
  const evidence = documentWeighingSchema.safeParse(result.data);
  const value = evidence.success ? evidence.data : null;
  const approveAction = DOCUMENT_WEIGH_APPROVERS.includes(role) && value && value.state !== "missing"
    ? approveDispatchWeighingAction.bind(null, { id: value.session_id, version: value.version })
    : undefined;
  return <DocumentWeighingPanel value={value} error={Boolean(result.error) || !evidence.success}
    openHref={role === "accounts" ? undefined : homeWorkHref("dispatch", dispatchId, "specialist", "weigh.open")} approveAction={approveAction} />;
}


async function DispatchReservationPanel({ dispatchId, page }: { dispatchId: string; page: number }) {
  const context = await getSessionContext();
  if (!can(context.role, "read", "dispatches") || !can(context.role, "read", "inventory_reservations")) return null;
  const supabase = await createClient();
  const pageHref = (value: number) => `/dispatches/${encodeURIComponent(dispatchId)}?reservationPage=${value}#stock-reservations`;
  let result: DispatchReservationLedgerPage | null = null;
  try { result = await loadDispatchReservationLedgerPage(supabase, dispatchId, page); } catch {
    // Missing or invalid evidence cannot establish zero stock commitments.
  }
  if (!result) return <Card id="stock-reservations" className="border-slate-200 shadow-sm">
    <CardHeader><h2 className="section-title">Dispatch reservations are unavailable</h2></CardHeader>
    <CardContent><p role="alert" className="text-sm font-medium text-slate-600">Reservation quantities for the source order could not be verified. Retry after its data and database connection are restored.</p>
      <Link href={pageHref(page)} className="mt-3 inline-block text-sm font-semibold text-orange">Retry loading reservations</Link></CardContent>
  </Card>;
  if (!result.ledger || !result.order_id) return <Card id="stock-reservations" className="border-slate-200 shadow-sm">
    <CardHeader><h2 className="section-title">Order reservation ledger</h2></CardHeader>
    <CardContent><p className="text-sm font-medium text-slate-600">No source order is linked to this dispatch. Link the correct order before reviewing its reservation quantities.</p></CardContent>
  </Card>;
  const ledger = result.ledger;

  return (
    <Card id="stock-reservations" className="min-w-0 overflow-hidden border-slate-200 shadow-sm">
      <CardHeader><div className="flex flex-wrap items-start justify-between gap-3"><h2 className="section-title">Order reservation ledger</h2>
        <Link href="/inventory/reservations" className="text-sm font-semibold text-orange">Open inventory ledger</Link></div>
        <p className="mt-2 text-sm text-slate-500">Totals cover the source order across all dispatches. <Link className="font-semibold text-slate-700 hover:text-orange" href={`/orders/${result.order_id}`}>Order {result.order_number ?? result.order_id}</Link></p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <DispatchReservationMetric label="Open holds" value={formatWeight(ledger.summary.open_weight_kg)} detail={`${ledger.summary.active_count.toLocaleString("en-IN")} active reservations`} />
          <DispatchReservationMetric label="Consumed stock" value={formatWeight(ledger.summary.consumed_weight_kg)} detail="Posted consumption for the source order" />
          <DispatchReservationMetric label="Released holds" value={formatWeight(ledger.summary.released_weight_kg)} detail="Unconsumed commitments released or cancelled" />
          <DispatchReservationMetric label="Reservations" value={ledger.total_count.toLocaleString("en-IN")} detail="All source-order records; ten per page" />
        </div>
        <p className="text-sm font-medium text-slate-500">Consumption is posted automatically with the dispatch. Open holds include active, unconsumed quantities. Released holds free commitments; physical returns require a recorded receipt. Lifecycle status stays as recorded.</p>
        <div className="overflow-x-auto rounded-2xl border border-slate-200">
          <table className="industrial-table min-w-[1100px]"><thead><tr><th>Profile</th><th>Bundle / location</th><th>Reserved</th><th>Consumed</th><th>Open hold</th><th>Released hold</th><th>Status</th></tr></thead>
            <tbody>{ledger.rows.map(row => <tr key={row.id} data-reservation-id={row.id}>
              <td className="font-black text-slate-950">{row.profile_code ?? "Profile unavailable"}<p className="text-xs font-semibold text-slate-500">{row.profile_name ?? ""}</p></td>
              <td>{row.bundle_number ?? "Bundle unavailable"}<p className="text-xs text-slate-500">{row.location ?? "No location"}</p></td>
              <td><DispatchReservationQuantity weight={row.reserved_weight_kg} length={row.reserved_length_m} pieces={row.reserved_pieces} /></td>
              <td><DispatchReservationQuantity weight={row.consumed_weight_kg} length={row.consumed_length_m} pieces={row.consumed_pieces} /></td>
              <td><DispatchReservationQuantity weight={row.open_weight_kg} length={row.open_length_m} pieces={row.open_pieces} /></td>
              <td><DispatchReservationQuantity weight={row.released_weight_kg} length={row.released_length_m} pieces={row.released_pieces} /></td>
              <td><Badge value={row.status} />{row.released_at ? <p className="mt-2 text-xs text-slate-500">{row.status === "consumed" ? "Closed" : "Released"} {formatDate(row.released_at)}</p> : null}</td>
            </tr>)}{!ledger.rows.length ? <tr><td colSpan={7} className="px-4 py-10 text-center font-semibold text-slate-500">No reservations are recorded for this source order.</td></tr> : null}</tbody>
          </table>
        </div>
        <nav aria-label="Dispatch reservation pages" className="flex flex-wrap items-center justify-between gap-3 text-sm font-semibold text-slate-600">
          <p>Page {ledger.page} of {Math.max(1, Math.ceil(ledger.total_count / 10))}</p><div className="flex gap-3">
            {ledger.page > 1 ? <Link href={pageHref(ledger.page - 1)} className="rounded-lg border border-slate-200 px-3 py-2">Previous</Link> : null}
            {ledger.page * 10 < ledger.total_count ? <Link href={pageHref(ledger.page + 1)} className="rounded-lg border border-slate-200 px-3 py-2">Next</Link> : null}
          </div>
        </nav>
      </CardContent>
    </Card>
  );
}

function DispatchReservationQuantity({ weight, length, pieces }: { weight: number; length: number | null; pieces: number | null }) {
  return <div className="whitespace-nowrap tabular-nums"><p className="font-semibold">{formatWeight(weight)}</p>
    <p className="mt-1 text-xs text-slate-500">{pieces === null ? "Pieces not captured" : `${pieces.toLocaleString("en-IN")} pieces`}</p>
    <p className="text-xs text-slate-500">{length === null ? "Metres not captured" : `${formatFixedDecimal(length, 3)} m`}</p></div>;
}

function DispatchReservationMetric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <div className="min-w-0 rounded-xl bg-slate-50 p-3"><p className="text-xs font-bold uppercase text-slate-500">{label}</p>
    <p className="mt-1 break-words text-xl font-black text-slate-950">{value}</p><p className="mt-1 text-xs text-slate-500">{detail}</p></div>;
}
