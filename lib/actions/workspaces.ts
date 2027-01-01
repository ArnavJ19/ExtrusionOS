"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { WORKSPACE_READS, workspaceCommandSchema } from "@/lib/workspaces/catalog";

type Result = { success: true; data: unknown } | { success: false; error: string; code?: string };
/** Phase 13: company, person and role come from the session; the database rechecks the role for every workspace and metric. */
export async function workspaceAction(input: unknown): Promise<Result> {
  const parsed = workspaceCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId) return { success: false, error: "You do not have permission for this action." };
    const { command, ...payload } = parsed.data;
    const result = await (await createClient()).rpc("workspace_command" as never, { p_command: command, p_payload: payload } as never);
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, code: "missing", error: "This feature is not available yet. Existing workflows remain available." };
      if (["23514", "22023", "P0002"].includes(code)) return { success: false, error: result.error.message };
      if (code === "42501") return { success: false, code: "denied", error: "Your role cannot open this." };
      return { success: false, error: "The request could not be completed. Refresh and retry." };
    }
    if (!WORKSPACE_READS.has(command)) {
      try { revalidatePath("/settings/workspaces"); revalidatePath("/workspace", "layout"); } catch { /* the next navigation reloads */ }
    }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "The request could not be completed. Retry." }; }
}
