"use server";

import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { productionLinePlannerRoles, productionLinePlanSchema } from "@/lib/workflow/production-line-output";

export async function saveProductionLinePlanAction(input: unknown) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !productionLinePlannerRoles.some(role => role === context.role)) {
      return { success: false as const, error: "You do not have permission to allocate a production plan." };
    }
    const parsed = productionLinePlanSchema.safeParse(input);
    if (!parsed.success) return { success: false as const, error: parsed.error.issues[0].message };
    const db = await createClient();
    const result = await db.rpc("set_production_line_plan", {
      p_job_id: parsed.data.job_id, p_expected_version: parsed.data.expected_version, p_lines: parsed.data.lines,
      p_planned_pieces: parsed.data.planned_pieces ?? null,
    });
    if (result.error || !result.data) throw result.error ?? new Error("The line allocation could not be saved.");
    revalidatePath(`/production/${parsed.data.job_id}`);
    revalidatePath("/orders/[id]", "page");
    return { success: true as const };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not allocate the production plan.") };
  }
}
