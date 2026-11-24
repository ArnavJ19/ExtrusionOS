"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

export async function validateReferenceRepairsAction(input: unknown) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin"].includes(context.role)) return { success: false as const, error: "Only an owner or admin may validate reference repairs" };
    const parsed = z.string().trim().min(10).max(2000).safeParse(input);
    if (!parsed.success) return { success: false as const, error: "Record the reviewed reconciliation evidence (10 to 2000 characters)" };
    const db = await createClient();
    const result = await db.rpc("validate_fs_reference_constraints", { p_reason: parsed.data });
    if (result.error) throw result.error;
    const output = z.object({ validated: z.array(z.string()), pending: z.array(z.string()), maintenance_mapping_required: z.boolean() }).safeParse(result.data);
    if (!output.success) throw Error("Validation outcome could not be confirmed. Reload reference health before retrying.");
    revalidatePath("/settings/data-health");
    return { success: true as const, data: output.data };
  } catch (error) { return { success: false as const, error: getErrorMessage(error, "Could not validate reference repairs") }; }
}
