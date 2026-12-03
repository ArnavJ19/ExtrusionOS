"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { maintenanceChargePaise, maintenanceSpareThousandths } from "@/lib/calculations/maintenance-amounts";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { maintenanceSaveInput } from "@/lib/validations/maintenance";
import { maintenanceBillUploadRules, validateUploadFile } from "@/lib/validations/uploads";

const id = z.string().uuid();
const correctionInput = z.strictObject({ usage: id, reason: z.string().trim().min(10).max(2000) });
const billInput = z.strictObject({ request: id, name: z.string().min(1).max(140), size: z.number().int().positive(), type: z.string() });
const spareMinimumInput = z.strictObject({ part: id, minimum: z.string().max(30), critical: z.boolean() });
const countNote = z.string().trim().min(10).max(2000);
const countChange = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("submit"), request: id, part: id, quantity: z.string().trim().min(1).max(30), note: countNote }),
  z.strictObject({ kind: z.literal("review"), request: id, decision: z.enum(["approved", "rejected"]), note: countNote }),
]);
const spareBalance = z.object({
  id,
  unit: z.string(),
  current_stock: z.number(),
  opening: z.number().nullable(),
  ledger_balance: z.number().nullable(),
  pending_count: z.object({
    id, counted: z.number(), recorded_before: z.number(), ledger_before: z.number(), reason: z.string(), can_approve: z.boolean()
  }).nullable()
});

async function writer() {
  const context = await getSessionContext();
  if (!["owner", "admin", "production_manager"].includes(context.role)) throw Error("You do not have permission to change maintenance records.");
  return context;
}

export async function prepareMaintenanceBillAction(input: unknown) {
  try {
    const context = await writer();
    const bill = billInput.parse(input);
    const validation = validateUploadFile(bill, maintenanceBillUploadRules);
    if (!validation.ok) throw Error(validation.error ?? "Select a valid maintenance bill.");
    return { success: true as const, path: `${context.companyId}/breakdowns/${bill.request}-${bill.name.replace(/[^a-zA-Z0-9._-]/g, "-")}` };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not prepare the maintenance bill.") };
  }
}

export async function saveMaintenanceRecordAction(input: unknown) {
  try {
    const { request, kind, ...fields } = maintenanceSaveInput.parse(input);
    await writer();
    let payload: Record<string, string | number | null> = fields;
    if ("cost" in fields) {
      const paise = maintenanceChargePaise(fields.cost);
      const thousandths = maintenanceSpareThousandths(fields.spare_quantity);
      if (paise === null) throw Error("Enter a valid, nonnegative external charge.");
      if (thousandths === null || (thousandths > 0) !== Boolean(fields.spare_id)) {
        throw Error("Select a spare and enter a positive quantity with at most three decimal places.");
      }
      payload = { ...fields, cost: paise / 100, spare_quantity: thousandths / 1000 };
      delete payload.failure_category;
    }
    const db = await createClient();
    const result = "failure_category" in fields
      ? await db.rpc("save_maintenance_breakdown_category", { p_request: request, p_payload: payload, p_category: fields.failure_category })
      : await db.rpc("save_maintenance_record", { p_request: request, p_kind: kind, p_payload: payload });
    if (result.error) throw result.error;
    const recordId = id.parse(result.data);
    revalidatePath("/maintenance");
    return { success: true as const, id: recordId };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not save the maintenance record.") };
  }
}

export async function updateMaintenanceSpareMinimumAction(input: unknown) {
  try {
    await writer();
    const { part, minimum, critical } = spareMinimumInput.parse(input);
    const thousandths = maintenanceSpareThousandths(minimum);
    if (thousandths === null) throw Error("Enter a valid minimum with at most three decimal places.");
    const db = await createClient();
    const result = await db.rpc("set_maintenance_spare_minimum", { p_part: part, p_minimum: thousandths / 1000, p_critical: critical });
    if (result.error) throw result.error;
    revalidatePath("/maintenance");
    return { success: true as const, id: id.parse(result.data) };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not update the spare minimum.") };
  }
}

export async function resolveMaintenanceBreakdownAction(input: unknown) {
  try {
    await writer();
    const db = await createClient();
    const result = await db.rpc("resolve_maintenance_breakdown", { p_id: id.parse(input) });
    if (result.error) throw result.error;
    revalidatePath("/maintenance");
    return { success: true as const, id: id.parse(result.data) };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not resolve the breakdown.") };
  }
}

export async function reverseMaintenanceSpareUsageAction(input: unknown) {
  try {
    const context = await writer();
    if (!["owner", "admin"].includes(context.role)) throw Error("Only an owner or admin can return a spare issue.");
    const { usage, reason } = correctionInput.parse(input);
    const db = await createClient();
    const result = await db.rpc("reverse_maintenance_spare_usage", { p_usage: usage, p_reason: reason });
    if (result.error) throw result.error;
    revalidatePath("/maintenance");
    return { success: true as const, id: id.parse(result.data) };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not return the spare issue.") };
  }
}

export async function readMaintenanceSpareLedgerAction(input: unknown) {
  try {
    await getSessionContext();
    const db = await createClient();
    const result = await db.rpc("get_maintenance_spare_ledger", { p_part: id.parse(input) });
    if (result.error) throw result.error;
    if (!result.data) throw Error("This spare part is unavailable in your company.");
    return { success: true as const, balance: spareBalance.parse(result.data) };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not read the spare ledger.") };
  }
}

export async function changeMaintenanceSpareCountAction(input: unknown) {
  try {
    const context = await writer();
    const change = countChange.parse(input);
    const db = await createClient();
    if (change.kind === "review" && !["owner", "admin"].includes(context.role)) {
      throw Error("Only an owner or admin can review a spare count.");
    }
    const thousandths = change.kind === "submit" ? maintenanceSpareThousandths(change.quantity) : null;
    if (change.kind === "submit" && thousandths === null) throw Error("Enter an actual spare count with at most three decimal places.");
    const result = change.kind === "submit"
      ? await db.rpc("submit_maintenance_spare_count", { p_request: change.request, p_part: change.part, p_counted: Number(thousandths) / 1000, p_reason: change.note })
      : await db.rpc("decide_maintenance_spare_count", { p_count: change.request, p_decision: change.decision, p_note: change.note });
    if (result.error) throw result.error;
    const recordId = id.parse(result.data);
    revalidatePath("/maintenance");
    return { success: true as const, id: recordId };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not save the spare count change.") };
  }
}
