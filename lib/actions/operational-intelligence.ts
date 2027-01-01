"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { INTELLIGENCE_READS, intelligenceCommandSchema } from "@/lib/intelligence/operational";

type Result = { success: true; data: unknown } | { success: false; error: string };
/** Company and role come from the session; the database rechecks the role and withholds money from roles that do not read it. */
export async function intelligenceAction(input: unknown): Promise<Result> {
  const parsed = intelligenceCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId) return { success: false, error: "You do not have permission for this action." };
    const { command, ...payload } = parsed.data;
    const result = await (await createClient()).rpc("intelligence_command", { p_command: command, p_payload: payload });
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, error: "This feature is not available yet. Existing workflows remain available." };
      if (["23514", "22023", "P0002"].includes(code)) return { success: false, error: result.error.message };
      if (code === "42501") return { success: false, error: "Your role cannot do this." };
      return { success: false, error: "The request could not be completed. Refresh and retry." };
    }
    if (!INTELLIGENCE_READS.has(command)) {
      try { revalidatePath("/insights/intelligence", "layout"); } catch { /* the next navigation reloads */ }
    }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "The request could not be completed. Retry." }; }
}
