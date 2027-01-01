"use server";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { GOVERNANCE_ROLES, governanceCommandSchema } from "@/lib/governance/security";

type Result = { success: true; data: unknown } | { success: false; error: string; code?: string };
/** Phase 15 (§46, §48): read only, owner and admin. Company and role come from the session; the database rechecks the role. */
export async function governanceAction(input: unknown): Promise<Result> {
  const parsed = governanceCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId || !(GOVERNANCE_ROLES as readonly string[]).includes(context.role)) return { success: false, code: "denied", error: "Only an owner or administrator can open this." };
    const { command, ...payload } = parsed.data;
    const result = await (await createClient()).rpc("governance_command" as never, { p_command: command, p_payload: payload } as never);
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, code: "missing", error: "This feature is not available yet. Existing workflows remain available." };
      if (code === "22023") return { success: false, error: result.error.message };
      if (code === "42501") return { success: false, code: "denied", error: "Only an owner or administrator can open this." };
      return { success: false, error: "The check could not be read. Refresh and retry." };
    }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "The check could not be read. Retry." }; }
}
