"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { QUALITY_RELEASE_READS, qualityReleaseCommandSchema } from "@/lib/quality/release";

type Result = { success: true; data: unknown } | { success: false; error: string };
/** Company and role come from the session; the database rechecks every role and every second-person rule. */
export async function qualityReleaseAction(input: unknown): Promise<Result> {
  const parsed = qualityReleaseCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId) return { success: false, error: "You do not have permission for this action." };
    const { command, ...payload } = parsed.data;
    const result = await (await createClient()).rpc("quality_release_command", { p_command: command, p_payload: payload });
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, error: "This feature is not available yet. Existing workflows remain available." };
      if (code === "23505") return { success: false, error: "That record already exists: the same restriction is open, or that document revision is registered." };
      if (code === "23514" || code === "22023") return { success: false, error: result.error.message };
      if (code === "42501") return { success: false, error: /different person/.test(result.error.message) ? result.error.message : "Your role cannot do this, or the record is not in your company." };
      return { success: false, error: "The request could not be completed. Refresh and retry." };
    }
    if (!QUALITY_RELEASE_READS.has(command)) {
      try { revalidatePath("/quality/release"); revalidatePath("/quality/engineering-documents"); } catch { /* recorded */ }
    }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "The request could not be completed. Retry." }; }
}
