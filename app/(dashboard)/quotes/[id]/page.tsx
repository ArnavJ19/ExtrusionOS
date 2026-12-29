import { RestrictionPanel } from "@/components/modules/approvals/exception-requests";
import { labelize } from "@/types/app";
import { RecordHistory } from "@/components/modules/fs-batch4/record-history";
import { RecordHistory as AccessRecordHistory } from "@/components/modules/shared/record-history";
import { canRequestException } from "@/lib/workflow/exception-requests";
import { RecordFollow } from "@/components/modules/notifications/record-follow";
import { canFollow } from "@/lib/workflow/subscriptions";
import { createClient } from "@/lib/supabase/server";
import { getSessionContext } from "@/lib/auth";
import { salesDemandRoles, type QuoteOpportunity } from "@/lib/sales-demand";
import { WinReason } from "@/components/modules/quotes/win-reason";
import { profileIdentities } from "@/lib/data/record-reads";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { formatCurrency, formatDate, formatWeight } from "@/lib/utils/format";
import Link from "next/link";
import { CommercialServiceLinks, loadCommercialServiceLinks } from "@/components/modules/customer-service/commercial-links";
import { can } from "@/lib/auth/permissions";
import { Download, Pencil } from "lucide-react";
import { PcdaLineReportControls } from "@/components/modules/shared/pcda-line-report-controls";
import { checkPcdaLineReadiness } from "@/lib/reports/pcda/readiness";
import { getReportTemplate } from "@/lib/reports/pcda/templates";
import { updateQuoteStatusAction } from "@/lib/actions/quotes-orders";
import { getAllowedQuoteStatusTransitions } from "@/lib/workflow/quote-status";
import type { QuoteStatus } from "@/types/app";
import { parseCompareParams } from "@/lib/workflow/quote-revision-compare";
import { loadQuoteComparison } from "@/lib/workflow/quote-revision-loader";
import { QuoteRevisionComparison } from "@/components/modules/quotes/quote-revision-comparison";
import { QuoteRateCheckPanel } from "@/components/modules/quotes/quote-rate-check";
import { RecordNextAction } from "@/components/modules/shared/record-next-action";
import { canReadRates, quoteRateCheckSchema } from "@/lib/workflow/costing-rates";
import { RelatedWorkPanel } from "@/components/modules/home-work/related-work-panel";
import { QuoteValidityPanel } from "@/components/modules/order-to-cash/quotes-alerts";
import { CopySummaryButton } from "@/components/modules/dispatch-autopilot/share";
import { CustomerConfirmationPanel } from "@/components/modules/dispatches/customer-confirmation-panel";
import { FreightPanel } from "@/components/modules/dispatch-autopilot/freight";
import { QuoteCapacityPanel } from "@/components/modules/autopilot-batch8/capacity";
import { CAPACITY_ROLES } from "@/lib/autopilot-batch8/commands";
import { QuoteFloorPanel, QuoteFollowupPanel } from "@/components/modules/quote-sales/quote-sales";
import { FREIGHT_ROLES, canInternalSummary, canSummarise } from "@/lib/dispatch-autopilot/commands";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";

const quoteStatusErrorMessages = {
  invalid_status: "Choose a valid quote status.",
  invalid_transition: "That quote status change is not permitted from its current stage.",
  approval_required: "This low-margin quote needs owner or admin approval before it can move forward.",
  exception_changed: "The quotation changed after its exception was approved. Request an exception for this version.",
  forbidden: "You do not have permission to update this quote.",
  not_found: "This quote could not be found for your company.",
  reprice: "Reprice this quotation at the current metal reference and send a new revision for acceptance.",
  update_failed: "The quote status could not be updated. Please try again.",
} as const;

type QuoteStatusErrorCode = keyof typeof quoteStatusErrorMessages;

function quoteStatusErrorCode(error?: string): QuoteStatusErrorCode {
  if (error === "This low-margin quote needs owner/admin approval.") return "approval_required";
  if (error === "The quotation changed after its exception was approved. Request an exception for this version") return "exception_changed";
  if (error === "Only owners and admins may approve low-margin quotations") return "approval_required";
  if (error === "You do not have permission to update quotations.") return "forbidden";
  if (error === "Quote not found for this company.") return "not_found";
  if (error === "Invalid quote status.") return "invalid_status";
  if (error?.startsWith("The quotation validity has ended") || error?.startsWith("The metal reference has changed")
    || error?.startsWith("Apply the current metal reference")) return "reprice";
  if (error?.startsWith("Quote cannot move") || error?.startsWith("The quote changed")) return "invalid_transition";
  return "update_failed";
}

export default async function QuoteDetailPage({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ statusError?: string | string[]; approval?: string; compareFrom?: string | string[]; compareTo?: string | string[] }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const statusErrorCode = typeof query.statusError === "string" && query.statusError in quoteStatusErrorMessages
    ? query.statusError as QuoteStatusErrorCode
    : null;
  const statusError = statusErrorCode ? quoteStatusErrorMessages[statusErrorCode] : null;
  const context = await getSessionContext();
  const supabase = await createClient();

  async function changeQuoteStatus(formData: FormData) {
    "use server";
    const status = String(formData.get("status") ?? "");
    const result = await updateQuoteStatusAction(id, status as QuoteStatus);
    if (!result.success) {
      redirect(`/quotes/${id}?statusError=${quoteStatusErrorCode(result.error)}`);
    }

    redirect(result.approvalPending ? `/quotes/${id}?approval=pending` : `/quotes/${id}`);
  }
  if (!can(context.role, "read", "quotes")) redirect("/dashboard");

  const { data: quoteRow, error } = await supabase
    .from("quotes_authorized")
    .select("id, company_id, quote_number, customer_id, quote_date, valid_until, status, subtotal, total_before_gst, gst_percent, gst_amount, grand_total, terms_and_conditions, delivery_timeline, payment_terms, notes, revision_number, low_margin_approval_required, approved_by, approved_at, total_margin_amount, estimated_profit_amount, estimated_profit_percent, approval_notes, sent_at, customer_decision_at, created_at, updated_at, created_by, deleted_at, dealer_id")
    .eq("id", id)
    .eq("company_id", context.companyId)
    .single();

  if (error || !quoteRow) {
    return (
      <div>
        <PageHeader title="Quote not found" description="The requested quote does not exist or you do not have permission." />
      </div>
    );
  }

  const [customerResult, itemsResult, orderResult, revisionsResult] = await Promise.all([
    supabase.from("customers").select("customer_name, company_name").eq("company_id", context.companyId).eq("id", quoteRow.customer_id).maybeSingle(),
    supabase.from("quote_items_authorized").select("id, company_id, quote_id, profile_id, die_id, item_description, quantity_pieces, length_per_piece_m, total_meters, section_weight_kg_per_m, total_weight_kg, finishing_type, finishing_charge_type, costing_complete, created_at, updated_at, source_record_id, source_line_id, section_number, section_code, section_name, customer_component_code, component_description, drawing_document_id, drawing_revision, drawing_approval_status, alloy_standard_id, alloy_id, temper_id, cl_uom, cl_per_uom, cl_meter, order_uom, order_quantity, quantity_kg, min_weight, max_weight, weight_tolerance, quantity_calculation_method, packing_mode_id, invoice_calc_uom, standard_length, cut_length, bundle_quantity, packing_instruction, customer_packing_requirement, scrap_allowance_percent, expected_recovery_percent, effective_weight_kg, minimum_billing_weight_kg, billing_weight_kg, die_amortization_type, die_amortization_quantity_kg, packing_in_conversion, include_packing_in_basic, input_billet_weight, output_good_weight, rejected_weight, rework_weight, packing_weight, freight_weight, theoretical_weight, actual_weight, revision_number, billet_rate_per_kg, conversion_charge_per_kg, finishing_charge, die_amortization_amount, packing_charge, transport_charge, other_charges, sales_price_override, line_subtotal, line_total_before_gst, price_per_kg, price_per_meter, material_price, value_added_service_price, basic_price, freight_charge, alloy_surcharge_per_kg, re_cutting_charge_per_kg, testing_service_charge_per_kg, die_cost, die_service_charge, gst_percent, discount, margin_percent, net_rate, final_line_value, raw_material_cost, conversion_cost, finishing_cost, die_charge, margin_amount, minimum_margin_percent, approval_required, estimated_profit_amount, estimated_profit_percent, internal_cost, supplier_rate, internal_note, length_input_text").eq("company_id", context.companyId).eq("quote_id", id).order("created_at"),
    supabase.from("orders_authorized").select("id, order_number").eq("company_id", context.companyId).eq("quote_id", id).maybeSingle(),
    supabase.from("quote_revisions").select("id, revision_number, revised_at, reason, revised_by").eq("company_id", context.companyId).eq("quote_id", id).order("revision_number", { ascending: false })
  ]);
  const profileIds = [...new Set((itemsResult.data ?? []).map((item: any) => item.profile_id).filter(Boolean))];
  const profilesResult = profileIds.length
    ? await profileIdentities(supabase, context.companyId).in("id", profileIds)
    : { data: [], error: null };
  const profileById = new Map((profilesResult.data ?? []).map((profile: any) => [profile.id, profile]));
  // Names for the approver and revision authors; an unreadable name shows as unrecorded, never a placeholder.
  const personIds = [...new Set([quoteRow.approved_by, ...(revisionsResult.data ?? []).map((rev: any) => rev.revised_by)].filter((value): value is string => typeof value === "string"))];
  const peopleResult = personIds.length
    ? await supabase.from("app_users").select("id, full_name").eq("company_id", context.companyId).in("id", personIds)
    : { data: [], error: null };
  const personName = new Map((peopleResult.data ?? []).map((person: any) => [person.id, person.full_name as string | null]));
  const quote = {
    ...quoteRow,
    customers: customerResult.data,
    quote_items: (itemsResult.data ?? []).map((item: any) => ({ ...item, aluminium_profiles: profileById.get(item.profile_id) ?? null })),
    orders: orderResult.data ? [orderResult.data] : [],
    quote_revisions: revisionsResult.data ?? []
  };
  const expiredForOrder = Boolean(quote.valid_until && quote.valid_until < getBusinessDateBoundaries().today);
  if (customerResult.error || itemsResult.error || orderResult.error || revisionsResult.error || profilesResult.error) {
    return <div><PageHeader title="Quote unavailable" description="Quote details could not be loaded for this company." /></div>;
  }

  const items = quote.quote_items || [];
  const linkedOrder = quote.orders && quote.orders.length > 0 ? quote.orders[0] : null;
  const canRecordWin = Boolean(linkedOrder) && !context.dealerId && ["owner", "admin", "sales_manager", "sales"].includes(context.role);
  const winReasonRead = canRecordWin ? await supabase.rpc("sales_outcome_summary", { p_command: "win.reason", p_payload: { quote_id: quote.id } }) : null;
  const revisions = quote.quote_revisions || [];
  const lineIds = items.map((item: any) => item.id);
  let reportRows: { id: string; record_id: string; generated_at: string }[] = [];
  if (lineIds.length) {
    const { data } = await supabase
      .from("technical_reports")
      .select("id, record_id, generated_at")
      .eq("company_id", context.companyId)
      .eq("record_type", "quote")
      .eq("template_key", "quote_line")
      .in("record_id", lineIds)
      .order("generated_at", { ascending: false })
      .limit(100);
    reportRows = data ?? [];
  }
  const canGeneratePcda = getReportTemplate("quote_line")?.roles.includes(context.role) ?? false;
  const allowedQuoteStatuses = getAllowedQuoteStatusTransitions(quote.status as QuoteStatus);
  // UPGRADE_EOS feature 25: compare two recorded versions (revision numbers or the current version).
  const comparePair = parseCompareParams(query.compareFrom, query.compareTo);
  const comparison = comparePair ? await loadQuoteComparison(supabase, context.companyId, quote.id, comparePair.from, comparePair.to) : null;
  const latestRevision = [...revisions].sort((a: any, b: any) => b.revision_number - a.revision_number)[0];
  // UPGRADE_EOS feature 85: rate check for commercial roles only; rates are never shown to dealers.
  const [rateCheckResult, metalTerms, opportunityRead] = await Promise.all([
    !context.dealerId && canReadRates(context.role) && items.length
      ? supabase.rpc("costing_rate_command", { p_command: "quote.check", p_payload: { quote_id: quote.id } }) : null,
    supabase.from("quote_metal_terms").select("source_name, base_rate_per_kg, rate_date").eq("company_id", context.companyId)
      .eq("quote_id", quote.id).eq("revision_number", quote.revision_number).maybeSingle(),
    !context.dealerId && salesDemandRoles.includes(context.role)
      ? supabase.rpc("sales_demand_command", { p_command: "quote.opportunity", p_payload: { quote_id: quote.id } }) : null
  ]);
  const opportunity = opportunityRead?.data as QuoteOpportunity | null;
  const rateCheckParsed = rateCheckResult && !rateCheckResult.error ? quoteRateCheckSchema.safeParse(rateCheckResult.data) : null;
  const rateCheck = rateCheckParsed?.success ? rateCheckParsed.data : null;
  const serviceLinks = await loadCommercialServiceLinks(supabase, context, id, "quote");

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-start justify-between gap-4 xl:flex-row">
        <PageHeader 
          title={`Quote ${quote.quote_number}`} 
          description={`Revision ${quote.revision_number} | ${formatDate(quote.quote_date)} | ${quote.customers?.company_name || quote.customers?.customer_name}`}
        />
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Badge value={quote.status} />
          {["owner", "admin"].includes(context.role) && can(context.role, "create", "quotes") ? <Link href={`/quotes/new?repeat_from=${encodeURIComponent(quote.id)}`} className="rounded-xl border border-neutral-200 px-3 py-2 text-sm font-bold">Repeat quotation</Link> : null}
          {!linkedOrder && !expiredForOrder && quote.status === "customer_approved" && !context.dealerId && can(context.role, "create", "orders") ? <Link href={`/orders/new?quoteId=${quote.id}`} className="flex items-center gap-2 rounded-xl bg-charcoal px-3 py-2 text-sm font-bold text-white transition hover:bg-charcoal/90">Review &amp; Create Order</Link> : null}
          {!linkedOrder && !expiredForOrder && quote.status === "customer_approved" && context.dealerId && can(context.role, "create", "dealer_orders") ? <Link href={`/dealer-orders/new?quoteId=${quote.id}`} className="flex items-center gap-2 rounded-xl bg-charcoal px-3 py-2 text-sm font-bold text-white transition hover:bg-charcoal/90">Create Dealer Order</Link> : null}
          {can(context.role, "update", "quotes") && quote.status !== "converted_to_order" ? <Link href={`/quotes/${quote.id}/edit`} className="flex items-center gap-2 rounded-xl bg-neutral-950 px-3 py-2 text-sm font-bold text-white shadow-lg transition hover:bg-neutral-800"><Pencil className="h-4 w-4" /> {expiredForOrder || statusErrorCode === "reprice" ? "Reprice quote" : "Edit"}</Link> : null}
          <a
            href={`/api/pdf/quote/${quote.id}`} 
            target="_blank" 
            className="flex items-center gap-2 rounded-xl bg-orange/10 px-3 py-2 text-sm font-bold text-orange transition hover:bg-orange hover:text-white"
          >
            <Download className="h-4 w-4" />
            PDF
          </a>
        </div>
      </div>
      <RecordNextAction context={context} record={{ kind: "quote", id, status: quote.status, linkedOrderId: linkedOrder?.id, completeCosting: items.length > 0 && items.every((item: any) => item.costing_complete === true) }} />
      <CommercialServiceLinks links={serviceLinks} />
      {metalTerms.data || opportunity ? <div className="flex flex-wrap gap-x-6 gap-y-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
        {opportunity ? <Link href={`/crm?opportunity=${opportunity.id}`} className="font-bold underline">CRM · {opportunity.name} ({opportunity.stage.replaceAll("_", " ")})</Link> : null}
        {opportunity?.enquiry_id ? <Link href={`/quotes/enquiries/${opportunity.enquiry_id}`} className="font-bold underline">Source enquiry</Link> : null}
        {metalTerms.data ? <span>Metal reference · {metalTerms.data.source_name} · {formatCurrency(metalTerms.data.base_rate_per_kg)}/kg · {formatDate(metalTerms.data.rate_date)}</span> : null}
      </div> : null}
      {canRecordWin ? <WinReason quoteId={id} initial={winReasonRead?.data} /> : null}

      {!context.dealerId ? <AccessRecordHistory type="quotes" id={id} anchor="audit-history" title="Detailed audit history" /> : null}
      {!context.dealerId && quote.low_margin_approval_required && canRequestException(context.role, "low_margin_quote") ? <RestrictionPanel exceptionType="low_margin_quote" entityId={quote.id} /> : null}

      {statusError ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800">
          {statusError}
        </div>
      ) : null}
      {query.approval === "pending" && quote.status === "internal_review" ? (
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
          First approval recorded. A different person must give the second approval.
        </p>
      ) : null}

      {!context.dealerId && canFollow(context.role, "quote") ? <RecordFollow entityType="quote" entityId={quote.id} /> : null}

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader>
              <h3 className="font-bold tracking-tight text-slate-900">Extrusion Items</h3>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="industrial-table w-full text-sm">
                  <thead>
                    <tr>
                      <th>Profile</th>
                      <th>Qty</th>
                      <th>Length</th>
                      <th>Weight</th>
                      <th>Finish</th>
                      <th>Invoice rate</th>
                      <th>Amount</th>
                      <th className="text-right">PCDA Report</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item: any) => (
                      <tr key={item.id} className="hover:bg-slate-50/50">
                        <td className="min-w-52 font-medium text-slate-900">
                          {item.section_code || item.aluminium_profiles?.profile_code || "-"}
                          <br/>
                          <span className="text-xs text-slate-500 font-normal">{item.component_description || item.item_description}</span>
                        </td>
                        <td>{item.order_quantity ?? item.quantity_pieces ?? "-"}</td>
                        <td>{(item.cut_length ?? item.length_per_piece_m) != null ? `${item.cut_length ?? item.length_per_piece_m}m` : "-"}</td>
                        <td className="whitespace-nowrap">{formatWeight(item.quantity_kg ?? item.billing_weight_kg)}</td>
                        <td>{item.finishing_type?.replace(/_/g, " ") ?? "-"}</td>
                        <td>{formatCurrency(item.net_rate ?? item.price_per_kg)}/kg actual</td>
                        <td className="whitespace-nowrap font-bold text-slate-900">{formatCurrency(item.final_line_value ?? item.line_total_before_gst)}</td>
                        <td>
                          <PcdaLineReportControls
                            templateKey="quote_line"
                            lineId={item.id}
                            canGenerate={canGeneratePcda}
                            readiness={checkPcdaLineReadiness(item, "quote")}
                            reports={reportRows
                              .filter((report) => report.record_id === item.id)
                              .map((report) => ({ id: report.id, generatedAt: report.generated_at }))}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {comparison ? (
            <Card id="version-comparison">
              <CardHeader>
                <h3 className="font-bold tracking-tight text-slate-900">Version Comparison</h3>
              </CardHeader>
              <CardContent>
                <QuoteRevisionComparison state={comparison} />
              </CardContent>
            </Card>
          ) : null}

          {rateCheck ? (
            <Card id="rate-check">
              <CardHeader>
                <h3 className="font-bold tracking-tight text-slate-900">Rate Check</h3>
              </CardHeader>
              <CardContent>
                <QuoteRateCheckPanel check={rateCheck} />
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardContent className="space-y-4 pt-5 text-sm">
              <div className="grid md:grid-cols-2 gap-6">
                <div>
                  <p className="font-bold uppercase tracking-wider text-slate-500 text-xs">Terms & Conditions</p>
                  <p className="text-slate-700 mt-1 whitespace-pre-wrap">{quote.terms_and_conditions || "-"}</p>
                </div>
                <div className="space-y-4">
                  <div>
                    <p className="font-bold uppercase tracking-wider text-slate-500 text-xs">Delivery Timeline</p>
                    <p className="text-slate-700 mt-1">{quote.delivery_timeline || "-"}</p>
                  </div>
                  <div>
                    <p className="font-bold uppercase tracking-wider text-slate-500 text-xs">Payment Terms</p>
                    <p className="text-slate-700 mt-1">{quote.payment_terms || "-"}</p>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card className="bg-charcoal bg-none text-white shadow-premium">
            <CardContent className="p-6 space-y-4">
              <div className="flex justify-between items-center pb-4 border-b border-white/10">
                <span className="text-slate-400 font-medium">Subtotal</span>
                <span className="font-bold">{formatCurrency(quote.subtotal)}</span>
              </div>
              <div className="flex justify-between items-center pb-4 border-b border-white/10">
                <span className="text-slate-500 font-medium">GST (line rates)</span>
                <span className="font-bold">{formatCurrency(quote.gst_amount)}</span>
              </div>
              <div className="flex justify-between items-center pt-2 text-lg">
                <span className="text-slate-300 font-bold">Grand Total</span>
                <span className="font-black text-orange">{formatCurrency(quote.grand_total)}</span>
              </div>
            </CardContent>
          </Card>

          {can(context.role, "approve", "quotes") && quote.low_margin_approval_required && (
            <div className="rounded-2xl border border-orange-500/30 bg-orange-50 p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-orange-800">Margin Alert</p>
              <p className="mt-1 text-sm font-medium text-orange-900">
                This quote requires approval because it falls below the minimum margin requirements.
              </p>
            </div>
          )}

          {can(context.role, "update", "quotes") ? (
            <Card className="border-orange/30 bg-orange/5">
              <CardHeader>
                <h3 id="quote-workflow" className="font-bold tracking-tight text-slate-900">Change quote status</h3>
              </CardHeader>
              <CardContent>
                {allowedQuoteStatuses.length ? <form action={changeQuoteStatus} className="space-y-3">
                  <label className="block space-y-1.5">
                    <span className="form-label">Quick status</span>
                    <select name="status" defaultValue={allowedQuoteStatuses[0]} className="form-input">
                      {allowedQuoteStatuses.map((status) => <option key={status} value={status}>{labelize(status)}</option>)}
                    </select>
                  </label>
                  <button type="submit" className="w-full rounded-xl bg-charcoal px-4 py-2.5 text-sm font-black text-white transition hover:bg-charcoal/90">Update Quote Status</button>
                  <p className="text-xs font-semibold leading-5 text-slate-500">Only the next valid commercial workflow steps are available.</p>
                </form> : <p className="text-sm font-semibold leading-6 text-slate-600">No manual status action is available. Edit a rejected or expired quote to create a new draft revision, or convert a customer-approved quote to an order.</p>}
              </CardContent>
            </Card>
          ) : null}

          {linkedOrder && (
            <Card>
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Linked Order</p>
                  <Link href={`/orders/${linkedOrder.id}`} className="mt-1 font-bold text-slate-900 hover:text-orange">
                    {linkedOrder.order_number}
                  </Link>
                </div>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <h3 className="font-bold tracking-tight text-slate-900">Status Info</h3>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <div>
                <p className="font-bold uppercase tracking-wider text-slate-500 text-xs">Valid Until</p>
                <p className="font-medium text-slate-900 mt-1">{formatDate(quote.valid_until)}</p>
              </div>
              {quote.sent_at && (
                <div>
                  <p className="font-bold uppercase tracking-wider text-slate-500 text-xs">Sent At</p>
                  <p className="font-medium text-slate-900 mt-1">{formatDate(quote.sent_at)}</p>
                </div>
              )}
              {quote.approved_by && (
                <div>
                  <p className="font-bold uppercase tracking-wider text-slate-500 text-xs">Approved By</p>
                  <p className="font-medium text-slate-900 mt-1">{personName.get(quote.approved_by) || "Name not recorded"}</p>
                </div>
              )}
            </CardContent>
          </Card>

          {revisions.length > 0 && (
            <Card>
              <CardHeader>
                <h3 className="font-bold tracking-tight text-slate-900">Revision History</h3>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {revisions.sort((a: any, b: any) => b.revision_number - a.revision_number).map((rev: any) => (
                    <div key={rev.id} className="text-sm border-l-2 border-slate-200 pl-4 py-1">
                      <p className="font-bold text-slate-900">Revision {rev.revision_number}</p>
                      <p className="text-xs text-slate-500 mt-0.5">Superseded {formatDate(rev.revised_at)} • {personName.get(rev.revised_by) || "Name not recorded"}</p>
                      {rev.reason && <p className="text-slate-700 mt-1 italic">&quot;{rev.reason}&quot;</p>}
                    </div>
                  ))}
                  <div className="text-sm border-l-2 border-slate-200 pl-4 py-1">
                    <p className="font-bold text-slate-900">Revision {quote.revision_number} (Current)</p>
                    <p className="text-xs text-slate-500 mt-0.5">{formatDate(quote.updated_at || quote.created_at)}</p>
                  </div>
                </div>
                <form method="get" action={`/quotes/${quote.id}#version-comparison`} className="mt-4 space-y-2 border-t border-slate-100 pt-4">
                  <p className="text-xs font-black uppercase tracking-[0.12em] text-slate-500">Compare versions</p>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1"><span className="form-label">From</span>
                      <select name="compareFrom" className="form-input" defaultValue={comparePair ? (comparePair.from === null ? "current" : String(comparePair.from)) : String(latestRevision?.revision_number ?? "")}>
                        {revisions.map((rev: any) => <option key={rev.id} value={String(rev.revision_number)}>Revision {rev.revision_number}</option>)}
                        <option value="current">Revision {quote.revision_number} (current)</option>
                      </select>
                    </label>
                    <label className="space-y-1"><span className="form-label">To</span>
                      <select name="compareTo" className="form-input" defaultValue={comparePair ? (comparePair.to === null ? "current" : String(comparePair.to)) : "current"}>
                        {revisions.map((rev: any) => <option key={rev.id} value={String(rev.revision_number)}>Revision {rev.revision_number}</option>)}
                        <option value="current">Revision {quote.revision_number} (current)</option>
                      </select>
                    </label>
                  </div>
                  <button type="submit" className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 transition hover:bg-slate-50">Compare</button>
                </form>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      {!context.dealerId && ["owner", "admin", "sales_manager", "sales"].includes(context.role) ? <QuoteValidityPanel quoteId={id} today={getBusinessDateBoundaries().today} /> : null}
      {!context.dealerId && ["owner", "admin", "sales_manager", "sales"].includes(context.role) ? <QuoteFloorPanel quoteId={id} canRequest /> : null}
      {!context.dealerId && ["owner", "admin", "sales_manager", "sales", "accounts"].includes(context.role) ? <QuoteFollowupPanel quoteId={id} canRecord={["owner", "admin", "sales_manager", "sales"].includes(context.role)} /> : null}
      {canSummarise("quote", context.role, Boolean(context.dealerId)) ? <CopySummaryButton kind="quote" id={id} canInternal={canInternalSummary("quote", context.role, Boolean(context.dealerId))} /> : null}
      {!context.dealerId ? <CustomerConfirmationPanel kind="quote" id={id} role={context.role} ready={quote.status === "sent" && !expiredForOrder} /> : null}
      {!context.dealerId && (FREIGHT_ROLES as readonly string[]).includes(context.role) ? <FreightPanel kind="quote" id={id} today={getBusinessDateBoundaries().today} /> : null}
      {/* AP-069: press load while promising a date. */}
      {!context.dealerId && (CAPACITY_ROLES as readonly string[]).includes(context.role) ? <QuoteCapacityPanel quoteId={id} canRecord={["owner", "admin", "sales_manager", "sales"].includes(context.role)} /> : null}
      {!context.dealerId ? <RelatedWorkPanel kind="quote" id={id} role={context.role} /> : null}
      {!context.dealerId ? <RecordHistory entityType="quote" entityId={id} /> : null}
    </div>
  );
}
