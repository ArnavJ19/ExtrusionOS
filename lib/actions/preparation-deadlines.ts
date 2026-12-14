"use server";

import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { canReadOrchestration, presentableDatabaseMessage, type ActionResult } from "@/lib/workflow/orchestration";
import { deadlinesSchema, preparationCommandSchema, type PreparationDeadlines } from "@/lib/workflow/preparation-deadlines";

const UNAVAILABLE = "Preparation deadlines need the database upgrade 20261213600000 to be applied first.";

/** Company, actor and role come from the session; the database rechecks the role for every command. */
export async function preparationAction(input: unknown): Promise<ActionResult<PreparationDeadlines>> {
  const parsed = preparationCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the lead times." };
  const mutation = parsed.data.command === "lead_times.set";
  try {
    const context = await getSessionContext();
    if (context.dealerId || !canReadOrchestration(context.role)) return { success: false, error: "This action is not permitted for your current session." };
    const supabase = await createClient();
    const payload = parsed.data.command === "lead_times.set" ? parsed.data.values : {};
    const result = await supabase.rpc("preparation_planning", { p_command: parsed.data.command, p_payload: payload });
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, unavailable: true, error: UNAVAILABLE };
      if (code === "42501") return { success: false, error: "Only the owner, admin, factory manager or production manager can change lead times." };
      return { success: false, uncertain: mutation, error: presentableDatabaseMessage(code, result.error.message ?? "")
        ?? (mutation ? "Confirmation is unavailable. Refresh to check whether the change was saved." : "Preparation deadlines could not be loaded. Retry.") };
    }
    const data = deadlinesSchema.safeParse(result.data);
    if (!data.success) return { success: false, error: "Preparation deadlines could not be read." };
    if (mutation) {
      for (const path of ["/production/preparation", "/notifications"]) { try { revalidatePath(path); } catch { /* the save stands */ } }
    }
    return { success: true, data: data.data };
  } catch {
    return { success: false, uncertain: mutation, error: mutation ? "Confirmation is unavailable. Refresh to check whether the change was saved." : "The request could not be completed. Retry." };
  }
}
