"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { calculateQuoteItem, calculateQuoteSummary } from "@/lib/calculations/quote";
import { buildQuoteItemPcdaFields, hasUnapprovedDrawing } from "@/lib/pcda/quote-order";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { todayIso } from "@/lib/utils/format";
import { orderSchema, quoteSchema } from "@/lib/validations/schemas";
import { canTransitionQuoteStatus } from "@/lib/workflow/quote-status";
import { quoteConfirmationStages, quotePreparationIssues } from "@/lib/workflow/quote-preparation";
import { quoteEditToken, quoteEditTokenSchema, sameQuoteEditToken, type QuoteEditConflict, type QuoteEditToken } from "@/lib/workflow/quote-edit-conflicts";
import type { QuoteStatus } from "@/types/app";
import { workflowStates } from "@/types/workflow.generated";
import { duplicateGate, duplicateMessage, type DuplicateConfirmation, type DuplicateMatch } from "@/lib/order-to-cash/duplicates";

const quoteStatusSchema = z.enum(workflowStates.quote);
const revisionLockedStatuses = ["approved_for_sending", "sent", "customer_approved", "customer_rejected", "expired", "converted_to_order"];
const lowMarginApprovalRoles = ["owner", "admin"];
const profileSelect = "id, profile_code, profile_name, section_weight_kg_per_m, section_perimeter_mm, hsn_code, section_number, section_code, section_name, drawing_document_id, drawing_revision, drawing_approval_status, alloy_standard_id, alloy_id, temper_id, min_weight, max_weight, weight_tolerance, actual_weight_kg_per_m, standard_length, bundle_quantity, pieces_per_bundle, meter_per_bundle, kg_per_bundle";
const unusableDieStatuses = ["inactive", "dead", "blocked", "retired", "scrapped", "under_maintenance"];

type SaveQuoteInput = z.input<typeof quoteSchema> & {
  editing_id?: string | null;
  edit_token?: QuoteEditToken | null;
  confirm_duplicate?: DuplicateConfirmation;
  opportunity_id?: string;
  enquiry_id?: string;
  reference_rate_id?: string;
};
type SaveOrderInput = z.input<typeof orderSchema> & { editing_id?: string | null; confirm_duplicate?: DuplicateConfirmation };
type ActionResult = { success: true; quoteId?: string; orderId?: string; approvalPending?: boolean } | { success: false; error: string; conflict?: QuoteEditConflict; duplicates?: DuplicateMatch[] };

function isLowMarginApprover(role: string) {
  return lowMarginApprovalRoles.includes(role);
}
function revalidateQuoteOrderPaths(quoteId?: string, orderId?: string) {
  for (const path of ["/quotes", "/quotes/database", "/orders", "/orders/database", "/crm", "/insights/order-book", "/insights/metal-exposure", ...(quoteId ? [`/quotes/${quoteId}`] : []), ...(orderId ? [`/orders/${orderId}`] : [])]) {
    try { revalidatePath(path); } catch { /* A cache outage cannot undo a confirmed business write. */ }
  }
}

function revalidateOrderPaths(orderId?: string) {
  revalidatePath("/orders");
  revalidatePath("/orders/database");
  if (orderId) revalidatePath(`/orders/${orderId}`);
}

export async function saveQuoteAction(input: SaveQuoteInput): Promise<ActionResult> {
  try {
    const context = await getSessionContext();
    const editingId = input.editing_id || null;
    if (context.dealerId || !['owner', 'admin'].includes(context.role)) return { success: false, error: "Only owners and admins can create or reprice quotations. Ask an owner or admin to prepare the priced quote." };
    if (!can(context.role, editingId ? "update" : "create", "quotes")) return { success: false, error: "You do not have permission to save quotations." };
    const editToken = editingId ? quoteEditTokenSchema.safeParse(input.edit_token) : null;
    if (editingId && !editToken?.success) return { success: false, error: "The edit version is missing. Reopen the quotation before editing." };

    const parsed = quoteSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Please check quote details." };
    const uuid = z.string().guid().optional();
    const demand = z.object({ opportunity_id: uuid, enquiry_id: uuid, reference_rate_id: uuid }).parse(input);

    const supabase = await createClient();

    const customerResult = await supabase
      .from("customers")
      .select("id")
      .eq("company_id", context.companyId)
      .eq("id", parsed.data.customer_id)
      .maybeSingle();
    if (customerResult.error) throw customerResult.error;
    if (!customerResult.data) return { success: false, error: "Selected customer is not available for this company." };

    const profileIds = [...new Set(parsed.data.items.map((item) => item.profile_id))];
    const dieIds = [...new Set(parsed.data.items.map((item) => item.die_id).filter(Boolean) as string[])];
    const [profilesResult, diesResult, currentQuoteResult] = await Promise.all([
      supabase.from("aluminium_profiles").select(profileSelect).eq("company_id", context.companyId).in("id", profileIds),
      dieIds.length ? supabase.from("dies").select("id, profile_id").eq("company_id", context.companyId).in("id", dieIds) : Promise.resolve({ data: [], error: null }),
      editingId ? supabase.from("quotes_authorized").select("id, company_id, quote_number, customer_id, quote_date, valid_until, status, subtotal, total_before_gst, gst_percent, gst_amount, grand_total, terms_and_conditions, delivery_timeline, payment_terms, notes, revision_number, low_margin_approval_required, approved_by, approved_at, total_margin_amount, estimated_profit_amount, estimated_profit_percent, approval_notes, sent_at, customer_decision_at, created_at, updated_at, created_by, deleted_at, dealer_id").eq("company_id", context.companyId).eq("id", editingId).maybeSingle() : Promise.resolve({ data: null, error: null })
    ]);
    if (profilesResult.error) throw profilesResult.error;
    if (diesResult.error) throw diesResult.error;
    if (currentQuoteResult.error) throw currentQuoteResult.error;
    if (editingId && !currentQuoteResult.data) return { success: false, error: "Quote not found for this company." };

    const profilesById = new Map((profilesResult.data ?? []).map((profile: any) => [profile.id, profile]));
    const diesById = new Map((diesResult.data ?? []).map((die: any) => [die.id, die]));
    const invalidItem = parsed.data.items.find((item) => {
      const profile = profilesById.get(item.profile_id);
      const die = item.die_id ? diesById.get(item.die_id) : null;
      return !profile || (item.die_id && (!die || die.profile_id !== item.profile_id));
    });
    if (invalidItem) return { success: false, error: "One quote item has a stale profile or die selection. Refresh and select it again." };
    const calculatedItems = parsed.data.items.map((item) => calculateQuoteItem({ ...item, perimeter_mm: profilesById.get(item.profile_id)?.section_perimeter_mm ?? null }));
    const summary = calculateQuoteSummary(calculatedItems, parsed.data.gst_percent);

    const currentQuote = currentQuoteResult.data;
    const currentToken = currentQuote ? quoteEditToken(currentQuote) : null;
    if (editingId && editToken?.success && !sameQuoteEditToken(editToken.data, currentToken)) {
      return { success: false, error: "Another employee changed this quotation. Your entries have been retained. Review the latest version before saving.",
        ...(currentToken && currentQuote ? { conflict: { token: currentToken, status: currentQuote.status, paymentTerms: currentQuote.payment_terms ?? "", deliveryTimeline: currentQuote.delivery_timeline ?? "", notes: currentQuote.notes ?? "", grandTotal: Number(currentQuote.grand_total) } } : {}) };
    }
    if (currentQuote?.status === "converted_to_order") {
      return { success: false, error: "Converted quotes cannot be revised. Update the linked order instead." };
    }
    const needsRevision = Boolean(editingId && currentQuote && revisionLockedStatuses.includes(currentQuote.status));
    const nextRevisionNumber = needsRevision ? Number(currentQuote?.revision_number ?? 1) + 1 : Number(currentQuote?.revision_number ?? 1);
    const quotePayload = {
      customer_id: parsed.data.customer_id,
      quote_date: parsed.data.quote_date,
      valid_until: parsed.data.valid_until || null,
      gst_percent: summary.gst_percent,
      terms_and_conditions: parsed.data.terms_and_conditions || null,
      delivery_timeline: parsed.data.delivery_timeline || null,
      payment_terms: parsed.data.payment_terms || null,
      approval_notes: parsed.data.approval_notes || null,
      notes: parsed.data.notes || null
    };

    const itemPayload = parsed.data.items.map((item, index) => {
      const profile = profilesById.get(item.profile_id);
      if (!profile) throw new Error("Selected profile is not available for this company.");
      const calculatedItem = calculatedItems[index];
      return {
        ...calculatedItem,
        ...buildQuoteItemPcdaFields({
          companyId: context.companyId,
          profile,
          item: { ...calculatedItem, item_description: item.item_description || null },
          gstPercent: item.gst_percent ?? parsed.data.gst_percent,
          quoteRevisionNumber: nextRevisionNumber
        }),
        // PCDA represents absent optional charges as null; quote storage requires zero.
        other_charges: Number(calculatedItem.other_charges ?? 0),
        packing_charge: Number(calculatedItem.packing_charge ?? 0),
        profile_id: item.profile_id,
        technical_option_id: item.technical_option_id || null,
        die_id: item.die_id || null,
        item_description: item.item_description || null,
        length_input_text: item.length_input_text ?? null,
        finishing_type: item.finishing_type,
        hsn_code: profile.hsn_code || null
      };
    });
    if (!editingId && !demand.enquiry_id) {
      // AP-097: the same customer and profiles quoted a moment ago.
      const gate = await duplicateGate(supabase, "quote", { customer_id: parsed.data.customer_id, profile_ids: profileIds }, input.confirm_duplicate);
      if (gate.blocked) return { success: false, error: duplicateMessage(gate.matches), duplicates: gate.matches };
    }
    const saveArgs = {
      p_quote_id: editingId,
      p_quote: quotePayload,
      p_items: itemPayload,
      p_expected_revision: editToken?.success ? editToken.data.revision : null,
      p_expected_updated_at: editToken?.success ? editToken.data.updatedAt : null,
      p_revision_reason: parsed.data.approval_notes || "Commercial revision"
    };
    const quoteResult = demand.opportunity_id || demand.enquiry_id || demand.reference_rate_id
      ? await supabase.rpc("save_sales_demand_quote", {
          ...saveArgs,
          p_opportunity_id: demand.opportunity_id ?? null,
          p_enquiry_id: demand.enquiry_id ?? null,
          p_reference_rate_id: demand.reference_rate_id ?? null
        })
      : await supabase.rpc("save_quote_atomic", saveArgs);
    if (quoteResult.error || !quoteResult.data) throw quoteResult.error ?? new Error("Could not save quote");
    const quoteId = String(quoteResult.data);

    revalidateQuoteOrderPaths(quoteId);
    if (demand.enquiry_id) {
      try { revalidatePath(`/quotes/enquiries/${demand.enquiry_id}`); } catch { /* The saved link is already committed. */ }
    }
    return { success: true, quoteId };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not save quote") };
  }
}

export async function updateQuoteStatusAction(quoteId: string, status: QuoteStatus): Promise<ActionResult> {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "update", "quotes")) return { success: false, error: "You do not have permission to update quotations." };
    const parsedStatus = quoteStatusSchema.safeParse(status);
    if (!parsedStatus.success || parsedStatus.data === "converted_to_order") return { success: false, error: "Invalid quote status." };

    const supabase = await createClient();
    const quoteResult = await supabase
      .from("quotes_authorized")
      .select("id, status, low_margin_approval_required")
      .eq("id", quoteId)
      .eq("company_id", context.companyId)
      .maybeSingle();
    if (quoteResult.error) throw quoteResult.error;
    if (!quoteResult.data) return { success: false, error: "Quote not found for this company." };
    const currentStatus = quoteResult.data.status as QuoteStatus;
    if (!canTransitionQuoteStatus(currentStatus, parsedStatus.data)) {
      return { success: false, error: `Quote cannot move from ${currentStatus.replace(/_/g, " ")} to ${parsedStatus.data.replace(/_/g, " ")}.` };
    }
    if (quoteResult.data.low_margin_approval_required && ["approved_for_sending", "sent", "customer_approved"].includes(parsedStatus.data) && !isLowMarginApprover(context.role)) {
      // UPGRADE_EOS feature 45: with an approved exception for this exact version, the database
      // guard decides (it rechecks the version, expiry and non-overridable limits).
      const exception = await supabase.rpc("exception_command", { p_command: "restriction.check", p_payload: { exception_type: "low_margin_quote", entity_id: quoteId } });
      const covered = !exception.error && Array.isArray(exception.data?.requests)
        && exception.data.requests.some((request: { status?: string; covers_current?: boolean }) => request.status === "approved" && request.covers_current === true);
      if (!covered) return { success: false, error: "This low-margin quote needs owner/admin approval." };
    }

    if (quoteConfirmationStages.includes(parsedStatus.data)) {
      const items = await supabase.from("quote_items_authorized").select("costing_complete").eq("company_id", context.companyId).eq("quote_id", quoteId);
      if (items.error) throw items.error;
      const issues = quotePreparationIssues(items.data ?? []);
      if (issues.length) return { success: false, error: issues.join(" ") };
    }
    const nowIso = new Date().toISOString();
    const metadata = {
      ...(parsedStatus.data === "draft" ? { approved_by: null, approved_at: null, sent_at: null, customer_decision_at: null } : {}),
      ...(parsedStatus.data === "approved_for_sending" && isLowMarginApprover(context.role) ? { approved_by: context.userId, approved_at: nowIso } : {}),
      ...(parsedStatus.data === "sent" ? { sent_at: nowIso } : {}),
      ...(["customer_approved", "customer_rejected"].includes(parsedStatus.data) ? { customer_decision_at: nowIso } : {})
    };
    const updateResult = await supabase
      .from("quotes")
      .update({ status: parsedStatus.data, ...metadata })
      .eq("id", quoteId)
      .eq("company_id", context.companyId)
      .eq("status", currentStatus)
      .select("id, status")
      .maybeSingle();
    if (updateResult.error) throw updateResult.error;
    if (!updateResult.data) return { success: false, error: "The quote changed while you were reviewing it. Refresh and try again." };

    revalidateQuoteOrderPaths(quoteId);
    return { success: true, quoteId, approvalPending: updateResult.data.status !== parsedStatus.data };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not update quote status") };
  }
}

export async function convertQuoteToOrderAction(quoteId: string): Promise<ActionResult> {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "update", "quotes") || !can(context.role, "create", "orders")) return { success: false, error: "You do not have permission to convert quotes to orders." };

    const supabase = await createClient();
    const quoteResult = await supabase
      .from("quotes_authorized")
      .select("id, company_id, quote_number, customer_id, quote_date, valid_until, status, subtotal, total_before_gst, gst_percent, gst_amount, grand_total, terms_and_conditions, delivery_timeline, payment_terms, notes, revision_number, low_margin_approval_required, approved_by, approved_at, total_margin_amount, estimated_profit_amount, estimated_profit_percent, approval_notes, sent_at, customer_decision_at, created_at, updated_at, created_by, deleted_at, dealer_id")
      .eq("id", quoteId)
      .eq("company_id", context.companyId)
      .maybeSingle();
    if (quoteResult.error) throw quoteResult.error;
    const quote = quoteResult.data;
    if (!quote) return { success: false, error: "Quote not found for this company." };

    const existingOrder = await supabase.from("orders").select("id").eq("company_id", context.companyId).eq("quote_id", quote.id).maybeSingle();
    if (existingOrder.error) throw existingOrder.error;
    if (existingOrder.data) {
      revalidateQuoteOrderPaths(quote.id, existingOrder.data.id);
      return { success: true, quoteId: quote.id, orderId: existingOrder.data.id };
    }
    if (quote.status !== "customer_approved") return { success: false, error: "Only customer-approved quotes can be converted to orders." };

    const quoteItems = await supabase.from("quote_items_authorized").select("id, company_id, quote_id, profile_id, die_id, item_description, quantity_pieces, length_per_piece_m, total_meters, section_weight_kg_per_m, total_weight_kg, finishing_type, finishing_charge_type, costing_complete, created_at, updated_at, source_record_id, source_line_id, section_number, section_code, section_name, component_description, drawing_document_id, drawing_revision, drawing_approval_status, alloy_standard_id, alloy_id, temper_id, cl_uom, cl_per_uom, cl_meter, order_uom, order_quantity, quantity_kg, min_weight, max_weight, weight_tolerance, quantity_calculation_method, invoice_calc_uom, standard_length, cut_length, bundle_quantity, scrap_allowance_percent, expected_recovery_percent, effective_weight_kg, minimum_billing_weight_kg, billing_weight_kg, die_amortization_type, die_amortization_quantity_kg, packing_in_conversion, include_packing_in_basic, input_billet_weight, output_good_weight, theoretical_weight, actual_weight, revision_number, billet_rate_per_kg, conversion_charge_per_kg, finishing_charge, die_amortization_amount, packing_charge, transport_charge, other_charges, sales_price_override, line_subtotal, line_total_before_gst, price_per_kg, price_per_meter, material_price, value_added_service_price, basic_price, freight_charge, die_cost, die_service_charge, gst_percent, discount, margin_percent, net_rate, final_line_value, raw_material_cost, conversion_cost, finishing_cost, die_charge, margin_amount, minimum_margin_percent, approval_required, estimated_profit_amount, estimated_profit_percent, internal_cost, supplier_rate, internal_note, length_input_text").eq("quote_id", quote.id).eq("company_id", context.companyId).order("created_at");
    if (quoteItems.error) throw quoteItems.error;
    if (!(quoteItems.data ?? []).length) return { success: false, error: "Quote has no line items to convert." };
    const unapprovedLine = (quoteItems.data ?? []).find(hasUnapprovedDrawing);
    if (unapprovedLine) return { success: false, error: `Drawing approval is pending for section ${unapprovedLine.section_number ?? unapprovedLine.section_code ?? "line item"}.` };

    const atomicResult = await supabase.rpc("convert_quote_to_order_atomic", {
      p_quote_id: quote.id,
      p_order: {
        order_date: todayIso(),
        priority: "normal",
        current_stage: "order_confirmed",
        order_value: quote.grand_total
      }
    });
    if (atomicResult.error || !atomicResult.data) throw atomicResult.error ?? new Error("Could not create order");
    const orderId = String(atomicResult.data);

    revalidateQuoteOrderPaths(quote.id, orderId);
    return { success: true, quoteId: quote.id, orderId };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not convert quote to order") };
  }
}

export async function saveOrderAction(input: SaveOrderInput): Promise<ActionResult> {
  try {
    const context = await getSessionContext();
    const editingId = input.editing_id || null;
    if (!can(context.role, editingId ? "update" : "create", "orders")) return { success: false, error: "You do not have permission to save orders." };

    const parsed = orderSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Please check order details." };

    const supabase = await createClient();
    const [customerResult, currentOrderResult] = await Promise.all([
      supabase.from("customers").select("id").eq("company_id", context.companyId).eq("id", parsed.data.customer_id).maybeSingle(),
      editingId ? supabase.from("orders_authorized").select("id, company_id, order_number, quote_id, customer_id, order_date, expected_dispatch_date, priority, current_stage, order_value, notes, created_at, updated_at, created_by, deleted_at, dealer_id, requested_weight_kg, dealer_fulfilled_weight_kg, manufacturing_weight_kg, fulfillment_notes, production_profile_id, production_die_id, production_quantity_kg, production_notes, production_pieces, billet_diameter_required_inch, billets_required, billets_allocated, billets_short, billet_allocation_status, branch_id, plant_id, order_origin, customer_name, company_name, quote_number, quote_revision_number, production_profile_code, production_profile_name, production_die_number").eq("company_id", context.companyId).eq("id", editingId).maybeSingle() : Promise.resolve({ data: null, error: null })
    ]);
    if (customerResult.error) throw customerResult.error;
    if (currentOrderResult.error) throw currentOrderResult.error;
    if (!customerResult.data) return { success: false, error: "Selected customer is not available for this company." };
    if (editingId && !currentOrderResult.data) return { success: false, error: "Order not found for this company." };

    const currentOrder = currentOrderResult.data;
    if (currentOrder) {
      const sameOptionalId = (requested: unknown, stored: unknown) => String(requested || "") === String(stored || "");
      const sameNumber = (requested: unknown, stored: unknown) => Math.abs(Number(requested ?? 0) - Number(stored ?? 0)) < 0.000001;
      const immutableIdentityChanged =
        !sameOptionalId(parsed.data.customer_id, currentOrder.customer_id)
        || !sameOptionalId(parsed.data.quote_id, currentOrder.quote_id)
        || !sameOptionalId(parsed.data.production_profile_id, currentOrder.production_profile_id)
        || !sameOptionalId(parsed.data.production_die_id, currentOrder.production_die_id)
        || !sameNumber(parsed.data.production_quantity_kg, currentOrder.production_quantity_kg)
        || !sameNumber(parsed.data.production_pieces, currentOrder.production_pieces)
        || !sameNumber(parsed.data.billet_diameter_required_inch, currentOrder.billet_diameter_required_inch)
        || !sameNumber(parsed.data.order_value, currentOrder.order_value)
        || parsed.data.order_date !== currentOrder.order_date;

      if (immutableIdentityChanged) {
        return {
          success: false,
          error: "Customer, quote, production requirement, order date, and value are fixed after order creation. Create a new order or revise the source quote instead."
        };
      }
    }

    const selectedQuoteResult = parsed.data.quote_id
      ? await supabase
        .from("quotes_authorized")
        .select("id, customer_id, dealer_id, status")
        .eq("company_id", context.companyId)
        .eq("id", parsed.data.quote_id)
        .maybeSingle()
      : { data: null, error: null };
    if (selectedQuoteResult.error) throw selectedQuoteResult.error;
    if (parsed.data.quote_id && !selectedQuoteResult.data) return { success: false, error: "Selected quote is not available for this company." };
    if (selectedQuoteResult.data && selectedQuoteResult.data.customer_id !== parsed.data.customer_id) return { success: false, error: "Selected quote does not match this customer." };
    const allowedLinkedQuoteStatuses = editingId ? ["customer_approved", "converted_to_order"] : ["customer_approved"];
    if (selectedQuoteResult.data && !allowedLinkedQuoteStatuses.includes(selectedQuoteResult.data.status)) {
      return { success: false, error: "Only customer-approved quotes can be linked to a new order." };
    }

    if (parsed.data.production_profile_id || parsed.data.production_die_id) {
      if (!parsed.data.production_profile_id || !parsed.data.production_die_id) {
        return { success: false, error: "Production profile and die must be selected together for direct production requirements." };
      }
      const [profileResult, dieResult] = await Promise.all([
        supabase
          .from("aluminium_profiles")
          .select("id, is_active, billet_diameter_required_inch")
          .eq("company_id", context.companyId)
          .eq("id", parsed.data.production_profile_id)
          .maybeSingle(),
        supabase
          .from("dies")
          .select("id, profile_id, die_status, billet_diameter_required_inch")
          .eq("company_id", context.companyId)
          .eq("id", parsed.data.production_die_id)
          .maybeSingle()
      ]);
      if (profileResult.error) throw profileResult.error;
      if (dieResult.error) throw dieResult.error;
      if (!profileResult.data) return { success: false, error: "Selected production profile is not available for this company." };
      if (profileResult.data.is_active === false) return { success: false, error: "Selected production profile is inactive." };
      if (!dieResult.data || dieResult.data.profile_id !== parsed.data.production_profile_id) return { success: false, error: "Selected production die does not match the production profile." };
      if (unusableDieStatuses.includes(String(dieResult.data.die_status ?? ""))) return { success: false, error: `Production die is ${String(dieResult.data.die_status).replace(/_/g, " ")} and cannot be used.` };
      const profileDiameter = Number(profileResult.data.billet_diameter_required_inch ?? 0);
      const dieDiameter = Number(dieResult.data.billet_diameter_required_inch ?? 0);
      const requestedDiameter = Number(parsed.data.billet_diameter_required_inch ?? 0);
      const expectedDiameter = requestedDiameter || dieDiameter || profileDiameter;
      if (expectedDiameter > 0 && dieDiameter > 0 && Math.abs(expectedDiameter - dieDiameter) > 0.001) {
        return { success: false, error: "Required billet diameter does not match the selected die." };
      }
      if (expectedDiameter > 0 && profileDiameter > 0 && Math.abs(expectedDiameter - profileDiameter) > 0.001) {
        return { success: false, error: "Required billet diameter does not match the selected profile." };
      }
    }

    const payload = {
      ...parsed.data,
      current_stage: editingId ? currentOrder?.current_stage ?? "order_confirmed" : "order_confirmed",
      quote_id: parsed.data.quote_id || null,
      production_profile_id: parsed.data.production_profile_id || null,
      production_die_id: parsed.data.production_die_id || null,
      expected_dispatch_date: parsed.data.expected_dispatch_date || null,
      production_notes: parsed.data.production_notes || null,
      notes: parsed.data.notes || null,
      dealer_id: context.dealerId ?? selectedQuoteResult.data?.dealer_id ?? currentOrder?.dealer_id ?? null,
      ...(editingId ? { order_number: currentOrder?.order_number } : {})
    };

    if (!editingId) {
      // AP-097: the same order entered twice by different people.
      const gate = await duplicateGate(supabase, "order", { customer_id: parsed.data.customer_id, quote_id: parsed.data.quote_id || null,
        order_value: parsed.data.order_value ?? null, production_profile_id: parsed.data.production_profile_id || null,
        production_quantity_kg: parsed.data.production_quantity_kg ?? null }, input.confirm_duplicate);
      if (gate.blocked) return { success: false, error: duplicateMessage(gate.matches), duplicates: gate.matches };
    }
    const result = await supabase.rpc("save_order_atomic", {
      p_order_id: editingId,
      p_order: payload
    });
    if (result.error || !result.data) throw result.error ?? new Error("Could not save order");

    const orderId = String(result.data);
    revalidateOrderPaths(orderId);
    return { success: true, orderId };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not save order") };
  }
}
