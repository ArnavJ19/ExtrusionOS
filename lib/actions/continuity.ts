"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { logEvent } from "@/lib/observability/log";
import { COMPATIBILITY_FUNCTIONS, CONTINUITY_ROLES, continuityCommandSchema } from "@/lib/continuity/continuity";

type Result = { success: true; data: unknown } | { success: false; error: string; code?: string };
const WRITES = new Set(["backup.record", "drill.record", "drill.review"]);

/** Phase 17 (§52): backup receipts, recovery drills and continuity signals. Owner and admin; the database rechecks the role. */
export async function continuityAction(input: unknown): Promise<Result> {
  const parsed = continuityCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId || !(CONTINUITY_ROLES as readonly string[]).includes(context.role)) return { success: false, code: "denied", error: "Only an owner or administrator can open this." };
    const { command } = parsed.data;
    // The status read always checks the functions this deployed build calls, so the list comes from the server, not the browser.
    const payload = command === "status" ? { required_functions: [...COMPATIBILITY_FUNCTIONS] } : parsed.data.payload;
    const started = Date.now();
    const result = await (await createClient()).rpc("continuity_command" as never, { p_command: command, p_payload: payload } as never);
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, code: "missing", error: "This needs the database upgrades up to 20261228100000 to be applied first." };
      if (code === "22023") return { success: false, error: result.error.message };
      if (code === "42501") return { success: false, code: "denied", error: "Only an owner or administrator can open this." };
      logEvent("error", "continuity.failed", { command, code, ms: Date.now() - started });
      return { success: false, error: "Continuity records could not be read. Refresh and retry." };
    }
    if (WRITES.has(command)) {
      logEvent("info", "continuity.recorded", { command, role: context.role, ms: Date.now() - started });
      for (const path of ["/dashboard", "/settings/continuity", "/settings/continuity/weekly", "/settings/continuity/backups", "/settings/continuity/drills"]) revalidatePath(path);
    }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "Continuity records could not be read. Retry." }; }
}
