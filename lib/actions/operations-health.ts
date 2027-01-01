"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { logEvent } from "@/lib/observability/log";
import { OPERATIONS_HEALTH_ROLES, operationsHealthCommandSchema } from "@/lib/operations/health";

type Result = { success: true; data: unknown } | { success: false; error: string; code?: string };
const WRITES = new Set(["incident.open", "incident.mitigate", "incident.resolve"]);

/** Phase 16 (§51): health signals, RPC latency and the incident register. Owner and admin; the database rechecks the role. */
export async function operationsHealthAction(input: unknown): Promise<Result> {
  const parsed = operationsHealthCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId || !(OPERATIONS_HEALTH_ROLES as readonly string[]).includes(context.role)) return { success: false, code: "denied", error: "Only an owner or administrator can open this." };
    const { command, payload } = parsed.data;
    const started = Date.now();
    const result = await (await createClient()).rpc("operations_health_command" as never, { p_command: command, p_payload: payload } as never);
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, code: "missing", error: "This feature is not available yet. Existing workflows remain available." };
      if (code === "22023") return { success: false, error: result.error.message };
      if (code === "42501") return { success: false, code: "denied", error: "Only an owner or administrator can open this." };
      logEvent("error", "operations_health.failed", { command, code, ms: Date.now() - started });
      return { success: false, error: "Operations health could not be read. Refresh and retry." };
    }
    if (WRITES.has(command)) {
      logEvent("info", "operations_incident.changed", { command, role: context.role, ms: Date.now() - started });
      revalidatePath("/settings/system-health");
      revalidatePath("/settings/system-health/incidents");
    }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "Operations health could not be read. Retry." }; }
}
