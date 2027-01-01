"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { MES_READS, mesCommandSchema } from "@/lib/workflow/mes";

type Result = { success: true; data: unknown } | { success: false; error: string };
/** Company and role come from the session; the database rechecks every role. */
export async function mesAction(input: unknown): Promise<Result> {
  const parsed = mesCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId) return { success: false, error: "You do not have permission for this action." };
    const { command, ...payload } = parsed.data;
    const result = await (await createClient()).rpc("mes_command", { p_command: command, p_payload: payload });
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, error: "This feature is not available yet. Existing workflows remain available." };
      // MES refusals (23514 / 22023) are written for the person at the screen.
      if (code === "23514" || code === "22023") return { success: false, error: /limits_need_source/.test(result.error.message) ? "Name the source of the limits." : result.error.message };
      if (code === "42501") return { success: false, error: "Your role cannot do this, or the record is not in your company." };
      return { success: false, error: "The request could not be completed. Refresh and retry." };
    }
    if (!MES_READS.has(command)) { try { revalidatePath("/production/recipe-control"); revalidatePath("/foundry/instruments"); } catch { /* recorded */ } }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "The request could not be completed. Retry." }; }
}
