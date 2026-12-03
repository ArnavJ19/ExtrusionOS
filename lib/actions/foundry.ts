"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { foundryBatchSchema } from "@/lib/validations/schemas";

type SaveFoundryBatchInput = {
  [key: string]: unknown;
  editing_id?: string | null;
  request_id?: string;
  expected_updated_at?: string;
};

type FoundryBatchActionResult =
  | { success: true; batchId: string }
  | { success: false; error: string };

function revalidateFoundryPaths(batchId?: string) {
  revalidatePath("/foundry");
  revalidatePath("/foundry/database");
  revalidatePath("/foundry/billets");
  revalidatePath("/foundry/scrap");
  revalidatePath("/foundry/external-sources");
  if (batchId) revalidatePath(`/foundry/${batchId}`);
}

export async function saveFoundryBatchAction(input: SaveFoundryBatchInput): Promise<FoundryBatchActionResult> {
  try {
    const context = await getSessionContext();
    const editingId = typeof input.editing_id === "string" ? input.editing_id : null;
    if (context.dealerId || !can(context.role, editingId ? "update" : "create", "foundry")) {
      return { success: false, error: "You do not have permission to save foundry batches." };
    }

    const parsed = foundryBatchSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") || "Please check foundry batch details." };
    }
    if (!editingId && parsed.data.status !== "planned") {
      return { success: false, error: "New foundry batches must start as planned." };
    }

    const review = z.object({ request_id: z.string().uuid(), editing_id: z.string().uuid().nullable(), expected_updated_at: z.string().datetime({ offset: true }).optional() })
      .safeParse({ request_id: input.request_id, editing_id: editingId, expected_updated_at: input.expected_updated_at });
    if (!review.success || (editingId && !review.data.expected_updated_at)) {
      return { success: false, error: "Reopen the foundry record to review its current version before saving." };
    }
    const payload: Record<string, unknown> = {
      ...parsed.data,
      scrap_id: parsed.data.scrap_id || null,
      external_source_id: parsed.data.external_source_id || null
    };
    if (!editingId) delete payload.batch_number;
    const supabase = await createClient();
    const result = await supabase.rpc("save_foundry_record", {
      p_kind: "heat", p_request: review.data.request_id, p_id: editingId,
      p_expected_updated_at: editingId ? review.data.expected_updated_at : null, p_record: payload
    });
    if (result.error || !result.data) throw result.error ?? new Error("Could not create foundry batch.");
    const batchId = z.string().uuid().parse(result.data);
    revalidateFoundryPaths(batchId);
    return { success: true, batchId };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not save foundry batch") };
  }
}
