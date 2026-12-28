"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { buildProductionJobPcdaFields, chooseProductionSourceLine } from "@/lib/pcda/production";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { isProductionOrderStageOpenForPlanning } from "@/lib/actions/production-order-eligibility";
import { productionJobSchema } from "@/lib/validations/schemas";
import { isUsableProductionDieStatus } from "@/lib/workflow/production-dies";
import { checkPlanningQuantity } from "@/lib/calculations/planning-quantity";
import { productionLineActualsSchema } from "@/lib/workflow/production-line-output";

const productionStatusSchema = productionJobSchema.shape.status;
const completeProductionJobSchema = z.object({
  job_id: z.string().guid("Select a production job"),
  actual_weight_kg: z.coerce.number().positive("Actual output weight must be greater than zero"),
  actual_pieces: z.coerce.number().int().nonnegative("Actual pieces cannot be negative"),
  actual_meters: z.coerce.number().nonnegative("Actual metres cannot be negative").optional().nullable(),
  scrap_weight_kg: z.coerce.number().nonnegative("Scrap weight cannot be negative").default(0),
  remarks: z.string().trim().max(2000, "Completion remarks are too long").optional().nullable()
});
const correctCompletedOutputSchema = z.object({
  job_id: z.string().guid(),
  actual_weight_kg: z.coerce.number().positive(),
  actual_pieces: z.coerce.number().int().nonnegative(),
  actual_meters: z.coerce.number().nonnegative(),
  reason: z.string().trim().min(8).max(2000),
  line_outputs: productionLineActualsSchema.optional(),
  expected_version: z.string().datetime({ offset: true }).optional()
});
const scheduleSlotStatusSchema = z.enum(["draft", "scheduled"]);
const assignPressSchema = z.object({
  production_job_id: z.string().guid("Select a production job"),
  machine_id: z.string().guid("Select an extrusion press"),
  planned_start_at: z.string().min(1, "Planned start is required"),
  planned_end_at: z.string().min(1, "Planned end is required"),
  shift: z.string().trim().optional().nullable(),
  sequence_number: z.coerce.number().int().nonnegative().default(0),
  capacity_kg: z.coerce.number().nonnegative().optional().nullable()
});
const scheduleSlotSchema = assignPressSchema.extend({
  id: z.string().guid().optional().nullable(),
  status: scheduleSlotStatusSchema.default("scheduled")
});
const billetAllocationSchema = z.object({
  billet_id: z.string().guid("Select a billet"),
  order_id: z.string().guid("Select an order")
});

type SaveProductionJobInput = z.input<typeof productionJobSchema> & {
  editing_id?: string | null;
  selected_billet_ids?: string[];
  quantity_basis?: unknown;
};
type ProductionActionResult = { success: true; jobId?: string; slotId?: string; requirementId?: string } | { success: false; error: string };

function revalidateProductionPaths(jobId?: string) {
  revalidatePath("/production");
  revalidatePath("/production/database");
  revalidatePath("/production/schedule");
  if (jobId) revalidatePath(`/production/${jobId}`);
}

async function loadProductionSourceLine(supabase: any, companyId: string, orderId: string, profileId: string, sourceLineId?: string | null) {
  const orderItems = await supabase
    .from("order_items_authorized")
    .select("id, company_id, order_id, profile_id, die_id, item_description, quantity_pieces, length_per_piece_m, total_meters, created_at, updated_at, source_record_id, source_line_id, section_number, section_code, section_name, component_description, drawing_document_id, drawing_revision, drawing_approval_status, alloy_standard_id, alloy_id, temper_id, cl_uom, cl_per_uom, cl_meter, order_uom, order_quantity, quantity_kg, section_weight_kg_per_m, min_weight, max_weight, weight_tolerance, quantity_calculation_method, invoice_calc_uom, standard_length, cut_length, bundle_quantity, packing_in_conversion, include_packing_in_basic, theoretical_weight, actual_weight, revision_number, hsn_code, quote_item_id, finishing_type, dealer_fulfilled_weight_kg, manufacturing_weight_kg, material_price, value_added_service_price, other_charges, basic_price, packing_charge, freight_charge, die_cost, die_service_charge, gst_percent, discount, net_rate, final_line_value, margin, internal_cost, supplier_rate, internal_note")
    .eq("company_id", companyId)
    .eq("order_id", orderId)
    .eq("profile_id", profileId)
    .order("created_at", { ascending: true });
  if (orderItems.error) throw orderItems.error;
  const orderLine = chooseProductionSourceLine(orderItems.data ?? [], profileId, sourceLineId);
  if (orderLine) return orderLine;
  if ((orderItems.data ?? []).length > 0) {
    throw new Error(sourceLineId
      ? "Selected order line does not match this order and profile."
      : "Select the exact order line before planning production.");
  }

  const order = await supabase.from("orders").select("id, quote_id").eq("company_id", companyId).eq("id", orderId).maybeSingle();
  if (order.error) throw order.error;
  if (!order.data?.quote_id) return null;
  throw new Error("This converted order has no order lines. Repair the quote-to-order conversion before planning production.");
}

function isAvailablePressStatus(status: unknown) {
  return ["active", "operational", "idle"].includes(String(status ?? ""));
}

async function validateMachineForPlanning(supabase: any, companyId: string, machineId?: string | null) {
  if (!machineId) return null;
  const result = await supabase
    .from("machines")
    .select("id, machine_type, status, is_active, press_capacity_ton")
    .eq("company_id", companyId)
    .eq("id", machineId)
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return { error: "Selected press is not available for this company." };
  if (result.data.machine_type !== "extrusion_press") return { error: "Selected machine is not an extrusion press." };
  if (result.data.is_active === false || !isAvailablePressStatus(result.data.status)) return { error: "Selected extrusion press is not available for planning." };
  return { machine: result.data };
}

async function validateSelectedBillets(supabase: any, companyId: string, orderId: string, jobId: string | null, selectedBilletIds: string[]) {
  if (!selectedBilletIds.length) return null;
  const billetsResult = await supabase
    .from("foundry_billets")
    .select("id, order_id, status, production_job_id, alloy, temper, billet_diameter_inch, allocation_requirement_id, order_billet_requirements(order_id, alloy, temper, billet_diameter_inch, status)")
    .eq("company_id", companyId)
    .in("id", selectedBilletIds);
  if (billetsResult.error) throw billetsResult.error;
  const billets = billetsResult.data ?? [];
  if (billets.length !== selectedBilletIds.length) return { error: "One or more selected billets are not available for this company." };

  const invalid = billets.find((billet: any) => {
    const requirement = Array.isArray(billet.order_billet_requirements) ? billet.order_billet_requirements[0] : billet.order_billet_requirements;
    if (billet.order_id !== orderId) return true;
    if (!["allocated", "issued"].includes(String(billet.status))) return true;
    if (billet.production_job_id && billet.production_job_id !== jobId) return true;
    if (requirement?.order_id && requirement.order_id !== orderId) return true;
    if (requirement?.status === "cancelled") return true;
    if (requirement?.alloy && String(requirement.alloy).trim().toLowerCase() !== String(billet.alloy ?? "").trim().toLowerCase()) return true;
    if (requirement?.temper && String(requirement.temper).trim().toLowerCase() !== String(billet.temper ?? "").trim().toLowerCase()) return true;
    if (requirement?.billet_diameter_inch && Number(requirement.billet_diameter_inch) !== Number(billet.billet_diameter_inch)) return true;
    return false;
  });
  if (invalid) return { error: "Selected billets must be allocated to this order, compatible with its alloy/diameter requirement, and not issued to another job." };
  return { billets };
}

export async function saveProductionJobAction(input: SaveProductionJobInput): Promise<ProductionActionResult> {
  try {
    const context = await getSessionContext();
    const editingId = input.editing_id || null;
    if (!can(context.role, editingId ? "update" : "create", "production")) return { success: false, error: "You do not have permission to save production jobs." };

    const parsed = productionJobSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Please check production job details." };
    if (!parsed.data.die_id) return { success: false, error: "Select an active or approved die for this order/profile before scheduling production." };

    const supabase = await createClient();
    const [orderResult, profileResult, dieResult, machineValidation, currentJobResult] = await Promise.all([
      supabase.from("orders").select("id, current_stage").eq("company_id", context.companyId).eq("id", parsed.data.order_id).maybeSingle(),
      supabase.from("aluminium_profiles").select("id, is_active, section_weight_kg_per_m").eq("company_id", context.companyId).eq("id", parsed.data.profile_id).maybeSingle(),
      supabase.from("dies").select("id, profile_id, die_status").eq("company_id", context.companyId).eq("id", parsed.data.die_id).maybeSingle(),
      validateMachineForPlanning(supabase, context.companyId, parsed.data.machine_id),
      editingId ? supabase.from("production_jobs_authorized").select("id, company_id, order_id, machine_id, die_id, profile_id, job_number, planned_date, shift, planned_quantity_kg, actual_quantity_kg, actual_meters, status, operator_name, remarks, created_at, updated_at, branch_id, plant_id, created_by, pieces, extrusion_efficiency_percent, required_billet_count, length_per_piece_m, actual_pieces, finishing_type, source_record_id, source_line_id, section_number, section_code, section_name, component_description, drawing_document_id, drawing_revision, drawing_approval_status, alloy_standard_id, alloy_id, temper_id, cl_uom, cl_per_uom, cl_meter, order_uom, order_quantity, quantity_kg, section_weight_kg_per_m, min_weight, max_weight, weight_tolerance, quantity_calculation_method, invoice_calc_uom, standard_length, cut_length, bundle_quantity, pieces_per_m_per_kg_per_bundle, packing_in_conversion, include_packing_in_basic, theoretical_weight, actual_weight, revision_number, material_price, value_added_service_price, basic_price, freight_charge, die_cost, die_service_charge, gst_percent, discount, net_rate, final_line_value, margin, internal_cost, supplier_rate, internal_note").eq("company_id", context.companyId).eq("id", editingId).maybeSingle() : Promise.resolve({ data: null, error: null })
    ]);
    if (orderResult.error) throw orderResult.error;
    if (profileResult.error) throw profileResult.error;
    if (dieResult.error) throw dieResult.error;
    if (currentJobResult.error) throw currentJobResult.error;
    if (!orderResult.data) return { success: false, error: "Selected order is not available for this company." };
    if (!isProductionOrderStageOpenForPlanning(orderResult.data.current_stage)) return { success: false, error: "Selected order is not open for production planning." };
    if (!profileResult.data) return { success: false, error: "Selected profile is not available for this company." };
    if (profileResult.data.is_active === false) return { success: false, error: "Selected profile is inactive and cannot be planned for production." };
    if (!dieResult.data || dieResult.data.profile_id !== parsed.data.profile_id) return { success: false, error: "Selected die does not match this profile." };
    if (!isUsableProductionDieStatus(dieResult.data.die_status)) return { success: false, error: `Die is ${String(dieResult.data.die_status).replace(/_/g, " ")} and cannot be used for production.` };
    if (machineValidation?.error) return { success: false, error: machineValidation.error };
    if (editingId && !currentJobResult.data) return { success: false, error: "Production job not found for this company." };

    const selectedBilletIds = Array.isArray(input.selected_billet_ids) ? [...new Set(input.selected_billet_ids.filter(Boolean))] : [];
    if (Number(parsed.data.required_billet_count || 0) > 0 && selectedBilletIds.length === 0) {
      return { success: false, error: "Select at least one allocated billet for this production job. Partial production is allowed when billet supply is tight." };
    }
    const billetValidation = await validateSelectedBillets(supabase, context.companyId, parsed.data.order_id, editingId, selectedBilletIds);
    if (billetValidation?.error) return { success: false, error: billetValidation.error };

    const currentJob = currentJobResult.data;
    const jobNumber = editingId ? currentJob?.job_number : (parsed.data.job_number || null);

    const sourceLine = await loadProductionSourceLine(
      supabase,
      context.companyId,
      parsed.data.order_id,
      parsed.data.profile_id,
      parsed.data.source_line_id
    );
    if (input.quantity_basis !== undefined && input.quantity_basis !== null) {
      const problem = checkPlanningQuantity(input.quantity_basis, sourceLine ? sourceLine.section_weight_kg_per_m : profileResult.data.section_weight_kg_per_m, parsed.data, sourceLine?.length_per_piece_m);
      if (problem) return { success: false, error: problem };
    }
    const payload = {
      ...parsed.data,
      status: editingId ? currentJob?.status ?? "planned" : "planned",
      machine_id: parsed.data.machine_id || null,
      planned_date: parsed.data.planned_date || null,
      length_per_piece_m: parsed.data.length_per_piece_m || sourceLine?.length_per_piece_m || null,
      shift: parsed.data.shift || null,
      operator_name: parsed.data.operator_name || null,
      remarks: parsed.data.remarks || null,
      ...buildProductionJobPcdaFields(sourceLine, context.companyId),
      ...(input.quantity_basis ? { pieces: parsed.data.pieces, planned_quantity_kg: parsed.data.planned_quantity_kg } : {}),
      job_number: jobNumber,
      created_by: currentJob?.created_by ?? context.userId
    };

    const result = await supabase.rpc("save_production_job_atomic", {
      p_job_id: editingId,
      p_job: payload,
      p_billet_ids: selectedBilletIds
    });
    if (result.error || !result.data) throw result.error ?? new Error("Could not save production job");
    const jobId = String(result.data);
    revalidateProductionPaths(jobId);
    return { success: true, jobId };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not save production job") };
  }
}

export async function updateProductionJobStatusAction(jobId: string, status: string, reason?: string | null): Promise<ProductionActionResult> {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "update", "production")) return { success: false, error: "You do not have permission to update production jobs." };
    const parsedStatus = productionStatusSchema.safeParse(status);
    if (!parsedStatus.success) return { success: false, error: "Invalid production job status." };
    if (parsedStatus.data === "completed") return { success: false, error: "Use the actual output form to complete production." };
    const supabase = await createClient();
    const result = await supabase.rpc("transition_production_job_atomic", {
      p_job_id: jobId,
      p_status: parsedStatus.data,
      p_reason: reason?.trim() || null
    });
    if (result.error || !result.data) throw result.error ?? new Error("Could not transition production job");
    revalidateProductionPaths(jobId);
    return { success: true, jobId };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not update production job status") };
  }
}

export async function completeProductionJobAction(
  input: z.input<typeof completeProductionJobSchema>
): Promise<ProductionActionResult> {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "update", "production")) {
      return { success: false, error: "You do not have permission to complete production jobs." };
    }
    const parsed = completeProductionJobSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? "Please check actual production output." };
    }

    const supabase = await createClient();
    const result = await supabase.rpc("complete_production_job_atomic", {
      p_job_id: parsed.data.job_id,
      p_actual_weight_kg: parsed.data.actual_weight_kg,
      p_actual_pieces: parsed.data.actual_pieces,
      p_actual_meters: parsed.data.actual_meters ?? null,
      p_scrap_weight_kg: parsed.data.scrap_weight_kg,
      p_remarks: parsed.data.remarks || null
    });
    if (result.error || !result.data) {
      throw result.error ?? new Error("Could not complete production job");
    }

    revalidateProductionPaths(parsed.data.job_id);
    revalidatePath("/production/finishing");
    revalidatePath("/packaging");
    revalidatePath("/quality");
    return { success: true, jobId: parsed.data.job_id };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not complete production job") };
  }
}

export async function correctCompletedProductionOutputAction(input: z.input<typeof correctCompletedOutputSchema>): Promise<ProductionActionResult> {
  try {
    const context = await getSessionContext();
    if (!["owner", "admin", "production_manager"].includes(context.role)) {
      return { success: false, error: "Only an owner, administrator, or production manager can correct completed output." };
    }
    const parsed = correctCompletedOutputSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Check corrected output and reason." };
    const supabase = await createClient();
    const result = parsed.data.line_outputs ? await supabase.rpc("record_production_line_output", {
      p_job_id: parsed.data.job_id,
      p_lines: parsed.data.line_outputs,
      p_scrap_lines: [],
      p_remarks: parsed.data.reason,
      p_correction: true,
      p_expected_version: parsed.data.expected_version ?? null
    }) : await supabase.rpc("correct_completed_production_output_atomic", {
      p_job_id: parsed.data.job_id,
      p_actual_weight_kg: parsed.data.actual_weight_kg,
      p_actual_pieces: parsed.data.actual_pieces,
      p_actual_meters: parsed.data.actual_meters,
      p_reason: parsed.data.reason
    });
    if (result.error || !result.data) throw result.error ?? new Error("Could not correct completed output");
    revalidateProductionPaths(parsed.data.job_id);
    revalidatePath("/production/finishing");
    revalidatePath("/packaging");
    revalidatePath("/quality");
    if (parsed.data.line_outputs) revalidatePath("/orders/[id]", "page");
    return { success: true, jobId: parsed.data.job_id };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not correct completed output") };
  }
}

export async function saveProductionScheduleSlotAction(input: z.input<typeof scheduleSlotSchema>): Promise<ProductionActionResult> {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "update", "production")) return { success: false, error: "You do not have permission to schedule production jobs." };
    const parsed = scheduleSlotSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Please check schedule details." };

    const supabase = await createClient();
    const [jobResult, machineValidation] = await Promise.all([
      supabase
        .from("production_jobs")
        .select("id, order_id, profile_id, die_id, status, planned_quantity_kg, order:orders(current_stage), die:dies(profile_id, die_status)")
        .eq("company_id", context.companyId)
        .eq("id", parsed.data.production_job_id)
        .maybeSingle(),
      validateMachineForPlanning(supabase, context.companyId, parsed.data.machine_id)
    ]);
    if (jobResult.error) throw jobResult.error;
    if (!jobResult.data) return { success: false, error: "Production job not found for this company." };
    if (machineValidation?.error) return { success: false, error: machineValidation.error };
    const order = Array.isArray(jobResult.data.order) ? jobResult.data.order[0] : jobResult.data.order;
    const die = Array.isArray(jobResult.data.die) ? jobResult.data.die[0] : jobResult.data.die;
    if (!isProductionOrderStageOpenForPlanning(order?.current_stage)) return { success: false, error: "This order is not open for press scheduling." };
    if (!die || die.profile_id !== jobResult.data.profile_id || !isUsableProductionDieStatus(die.die_status)) return { success: false, error: "This job does not have a usable die for press scheduling." };
    if (new Date(parsed.data.planned_end_at).getTime() <= new Date(parsed.data.planned_start_at).getTime()) {
      return { success: false, error: "Planned end must be after planned start." };
    }

    const payload = {
      production_job_id: parsed.data.production_job_id,
      machine_id: parsed.data.machine_id,
      planned_start_at: parsed.data.planned_start_at,
      planned_end_at: parsed.data.planned_end_at,
      shift: parsed.data.shift || null,
      sequence_number: parsed.data.sequence_number,
      capacity_kg: parsed.data.capacity_kg ?? jobResult.data.planned_quantity_kg ?? null,
      status: parsed.data.status
    };

    const result = await supabase.rpc("save_production_schedule_slot_atomic", {
      p_slot_id: parsed.data.id || null,
      p_slot: payload
    });
    if (result.error || !result.data) throw result.error ?? new Error("Could not save schedule slot");

    revalidateProductionPaths(parsed.data.production_job_id);
    return { success: true, jobId: parsed.data.production_job_id, slotId: String(result.data) };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not save production schedule") };
  }
}

export async function assignProductionJobToPressAction(input: z.input<typeof assignPressSchema>): Promise<ProductionActionResult> {
  return saveProductionScheduleSlotAction({ ...input, status: "scheduled" });
}

export async function releaseProductionJobToPressAction(slotId: string): Promise<ProductionActionResult> {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "update", "production")) return { success: false, error: "You do not have permission to release production jobs." };
    const parsedId = z.string().guid().safeParse(slotId);
    if (!parsedId.success) return { success: false, error: "Invalid production schedule slot." };
    const supabase = await createClient();
    const result = await supabase.rpc("release_production_schedule_slot_atomic", { p_slot_id: parsedId.data });
    if (result.error || !result.data) throw result.error ?? new Error("Could not release production schedule slot");
    const productionJobId = String(result.data);

    revalidateProductionPaths(productionJobId);
    return { success: true, jobId: productionJobId, slotId: parsedId.data };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not release production job to press") };
  }
}

export async function allocateBilletToOrderAction(input: z.input<typeof billetAllocationSchema>): Promise<ProductionActionResult> {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "update", "foundry")) return { success: false, error: "You do not have permission to allocate billets." };
    const parsed = billetAllocationSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Please check billet allocation details." };
    const supabase = await createClient();
    const result = await supabase.rpc("allocate_billet_to_order", { p_billet_id: parsed.data.billet_id, p_order_id: parsed.data.order_id });
    if (result.error) throw result.error;
    revalidatePath("/foundry");
    revalidatePath("/foundry/billets");
    revalidatePath(`/orders/${parsed.data.order_id}`);
    return { success: true, requirementId: result.data as string };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not allocate billet") };
  }
}

export async function reallocateBilletToOrderAction(input: z.input<typeof billetAllocationSchema>): Promise<ProductionActionResult> {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "update", "foundry")) return { success: false, error: "You do not have permission to reallocate billets." };
    const parsed = billetAllocationSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Please check billet allocation details." };
    const supabase = await createClient();
    const result = await supabase.rpc("reallocate_billet_to_order", { p_billet_id: parsed.data.billet_id, p_order_id: parsed.data.order_id });
    if (result.error) throw result.error;
    revalidatePath("/foundry");
    revalidatePath("/foundry/billets");
    revalidatePath(`/orders/${parsed.data.order_id}`);
    return { success: true, requirementId: result.data as string };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not reallocate billet") };
  }
}
