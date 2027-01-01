"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { DIE_ENGINEERING_READS, dieEngineeringCommandSchema } from "@/lib/dies/engineering";

type Result = { success: true; data: unknown } | { success: false; error: string };
/** Company and role come from the session; the database rechecks every role, source record and second-person rule. */
export async function dieEngineeringAction(input: unknown): Promise<Result> {
  const parsed = dieEngineeringCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId) return { success: false, error: "You do not have permission for this action." };
    const { command, ...payload } = parsed.data;
    const result = await (await createClient()).rpc("die_engineering_command", { p_command: command, p_payload: payload });
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, error: "This feature is not available yet. Existing workflows remain available." };
      if (code === "23505") return { success: false, error: "That already exists: the approval is active, or an open work order already comes from that source." };
      if (["23514", "22023", "P0002"].includes(code)) return { success: false, error: result.error.message };
      if (code === "42501") return { success: false, error: /different person|technician|this company/.test(result.error.message) ? result.error.message : "Your role cannot do this, or the record is not in your company." };
      return { success: false, error: "The request could not be completed. Refresh and retry." };
    }
    if (!DIE_ENGINEERING_READS.has(command)) {
      try { revalidatePath("/dies", "layout"); revalidatePath("/maintenance", "layout"); } catch { /* the next navigation reloads */ }
    }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "The request could not be completed. Retry." }; }
}
