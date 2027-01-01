"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { logEvent } from "@/lib/observability/log";
import { COMPATIBILITY_FUNCTIONS } from "@/lib/continuity/continuity";
import { ACCEPTANCE_PATH, ACCEPTANCE_ROLES, acceptanceCommandSchema, currentRelease } from "@/lib/go-live/acceptance";

type Result = { success: true; data: unknown } | { success: false; error: string; code?: string };
const WRITES = new Set(["evidence.record", "evidence.review"]);

/** Phase 20 (§55): mandatory go-live gates. Owner and admin; the database rechecks the role and the second person. */
export async function acceptanceAction(input: unknown): Promise<Result> {
  const parsed = acceptanceCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId || !(ACCEPTANCE_ROLES as readonly string[]).includes(context.role)) return { success: false, code: "denied", error: "Only an owner or administrator can open this." };
    const { command } = parsed.data;
    // The build's commit and the functions it calls come from the server, never from the browser.
    const release = currentRelease();
    const payload = command === "status"
      ? { required_functions: [...COMPATIBILITY_FUNCTIONS], ...(release ? { release_ref: release } : {}) }
      : parsed.data.payload;
    const started = Date.now();
    const result = await (await createClient()).rpc("acceptance_command" as never, { p_command: command, p_payload: payload } as never);
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, code: "missing", error: "This feature is not available yet. Existing workflows remain available." };
      if (code === "40001") return { success: false, code: "stale", error: "This gate has a newer result. Reload and review it before recording another." };
      if (code === "22023") return { success: false, error: result.error.message };
      if (code === "42501") return { success: false, code: "denied", error: "Only an owner or administrator can open this." };
      logEvent("error", "acceptance.failed", { command, code, ms: Date.now() - started });
      return { success: false, error: "Go-live gates could not be read. Refresh and retry." };
    }
    if (WRITES.has(command)) {
      logEvent("info", "acceptance.recorded", { command, role: context.role, ms: Date.now() - started });
      revalidatePath(ACCEPTANCE_PATH, "layout");
    }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "Go-live gates could not be read. Retry." }; }
}
