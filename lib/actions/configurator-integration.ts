"use server";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { integrationCommandSchema } from "@/lib/systems-configurator/integration";

type Result = { success: true; data: unknown } | { success: false; error: string; code?: string };
/** Phase 14 (§45): read only. Company and role come from the session; the database rechecks the role. */
export async function configuratorIntegrationAction(input: unknown): Promise<Result> {
  const parsed = integrationCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId) return { success: false, error: "You do not have permission for this action." };
    const { command, ...payload } = parsed.data;
    const result = await (await createClient()).rpc("configurator_integration_command" as never, { p_command: command, p_payload: payload } as never);
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, code: "missing", error: "This feature is not available yet. Existing workflows remain available." };
      if (code === "P0002") return { success: false, code: "not_found", error: "Configuration not found." };
      if (code === "22023") return { success: false, error: result.error.message };
      if (code === "42501") return { success: false, code: "denied", error: "Your role cannot open this." };
      return { success: false, error: "The check could not be read. Refresh and retry." };
    }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "The check could not be read. Retry." }; }
}
