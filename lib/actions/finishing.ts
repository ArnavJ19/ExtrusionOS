"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const finishingTransitionSchema = z.object({
  job_id: z.string().guid("Select a finishing job"),
  expected_updated_at: z.string().datetime({ offset: true }),
  status: z.enum(["sent_to_vendor", "in_process", "received", "rejected", "completed"]),
  vendor_id: z.string().guid("Select a finishing vendor").optional().nullable().or(z.literal("")),
  sent_date: z.string().optional().nullable(),
  received_date: z.string().optional().nullable(),
  output_weight_kg: z.coerce.number().nonnegative("Accepted output cannot be negative").optional().nullable(),
  rejection_weight_kg: z.coerce.number().nonnegative("Rejected weight cannot be negative").optional().nullable(),
  remarks: z.string().trim().max(2000, "Remarks are too long").optional().nullable()
});

type FinishingActionResult =
  | { success: true; jobId: string }
  | { success: false; error: string };

const measuredQuantity = z.string().regex(/^\d{1,8}(\.\d{1,3})?$/).refine(value => Number(value) > 0);
const sharedLotSchema = z.strictObject({
  request: z.string().guid(), allocation: z.string().guid(), kg: measuredQuantity, length: measuredQuantity,
  pieces: z.string().regex(/^[1-9]\d{0,8}$/), reference: z.string().trim().min(5).max(500)
});

const measurementSchema = z.strictObject({
  lot: z.string().guid(), version: z.string().datetime({ offset: true }), length: measuredQuantity,
  pieces: z.string().regex(/^[1-9]\d{0,8}$/), reference: z.string().trim().min(5).max(500)
});

export async function recordSharedFinishingMeasurementsAction(input: unknown): Promise<FinishingActionResult> {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !can(context.role, "update", "production")) {
      return { success: false, error: "You do not have permission to record accepted finishing measurements." };
    }
    const parsed = measurementSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: "Enter measured accepted pieces and metres with a receipt reference." };
    const value = parsed.data;
    const result = await (await createClient()).rpc("record_shared_finishing_measurements", {
      p_lot: value.lot, p_version: value.version, p_pieces: Number(value.pieces), p_length_m: value.length, p_reference: value.reference
    });
    if (result.error) throw result.error;
    const jobId = z.string().guid().parse(result.data);
    revalidatePath(`/production/finishing/${jobId}`);
    return { success: true, jobId };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not confirm the accepted measurements.") };
  }
}

export async function recordSharedFinishingLotAction(input: unknown): Promise<FinishingActionResult> {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !can(context.role, "update", "production")) {
      return { success: false, error: "You do not have permission to assign finishing lots." };
    }
    const parsed = sharedLotSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: "Enter a source document and positive measured kilograms, pieces and metres." };
    const value = parsed.data;
    const result = await (await createClient()).rpc("record_shared_finishing_lot", {
      p_request: value.request, p_allocation: value.allocation, p_kg: value.kg, p_pieces: Number(value.pieces),
      p_length_m: value.length, p_reference: value.reference
    });
    if (result.error) throw result.error;
    const jobId = z.string().guid().parse(result.data);
    revalidatePath("/production/[id]", "page");
    revalidatePath("/production/finishing");
    revalidatePath("/production/finishing/database");
    return { success: true, jobId };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not confirm the finishing lot. Retry with the same measurements.") };
  }
}

const finishingRetrySchema = z.object({
  rejected_job_id: z.string().guid("Select a rejected finishing job"),
  planned_date: z.string().min(1, "Retry planned date is required"),
  remarks: z.string().trim().max(2000, "Corrective instruction is too long").optional().nullable()
});

export async function transitionFinishingJobAction(
  input: z.input<typeof finishingTransitionSchema>
): Promise<FinishingActionResult> {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !can(context.role, "update", "production")) {
      return { success: false, error: "You do not have permission to update finishing jobs." };
    }

    const parsed = finishingTransitionSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? "Please check finishing details." };
    }
    if (parsed.data.status === "rejected" && Number(parsed.data.rejection_weight_kg ?? 0) <= 0) {
      return { success: false, error: "Enter the rejected weight before rejecting finishing output." };
    }
    if (parsed.data.status === "rejected" && !parsed.data.remarks?.trim()) {
      return { success: false, error: "Record the rejection reason before rejecting finishing output." };
    }

    const supabase = await createClient();
    const result = await supabase.rpc("record_finishing_transition", {
      p_job_id: parsed.data.job_id,
      p_expected_updated_at: parsed.data.expected_updated_at,
      p_status: parsed.data.status,
      p_vendor_id: parsed.data.vendor_id || null,
      p_sent_date: parsed.data.sent_date || null,
      p_received_date: parsed.data.received_date || null,
      p_output_weight_kg: parsed.data.output_weight_kg ?? null,
      p_rejection_weight_kg: parsed.data.rejection_weight_kg ?? null,
      p_remarks: parsed.data.remarks || null
    });
    if (result.error || !result.data) {
      throw result.error ?? new Error("Could not update finishing job");
    }

    revalidatePath("/production/finishing");
    revalidatePath("/production/finishing/database");
    revalidatePath("/production/finishing/[id]", "page");
    revalidatePath("/production");
    revalidatePath("/packaging");
    revalidatePath("/quality");
    return { success: true, jobId: String(result.data) };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not update finishing job") };
  }
}
export async function retryRejectedFinishingJobAction(
  input: z.input<typeof finishingRetrySchema>
): Promise<FinishingActionResult> {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "update", "production")) {
      return { success: false, error: "You do not have permission to retry finishing jobs." };
    }
    const parsed = finishingRetrySchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? "Please check retry details." };
    }

    const supabase = await createClient();
    const result = await supabase.rpc("retry_rejected_finishing_job_atomic", {
      p_rejected_job_id: parsed.data.rejected_job_id,
      p_planned_date: parsed.data.planned_date,
      p_remarks: parsed.data.remarks || null
    });
    if (result.error || !result.data) {
      throw result.error ?? new Error("Could not create finishing retry");
    }

    revalidatePath("/production/finishing");
    revalidatePath("/production/finishing/database");
    revalidatePath("/production/finishing/[id]", "page");
    revalidatePath("/production");
    return { success: true, jobId: String(result.data) };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not create finishing retry") };
  }
}
