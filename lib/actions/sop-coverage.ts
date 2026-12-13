"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { coverageCommandSchema, coverageSchema, type Coverage } from "@/lib/workflow/sop-coverage";

type Result = { success: true; data: Coverage } | { success: false; error: string };

/** Company and role come from the session; the database rechecks who may set a procedure's department. */
export async function sopCoverageAction(input: unknown): Promise<Result> {
  const parsed = coverageCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "Review the request." };
  try {
    const context = await getSessionContext();
    if (context.dealerId || !can(context.role, "read", "tasks")) return { success: false, error: "You do not have permission for this action." };
    const { command, ...payload } = parsed.data;
    const result = await (await createClient()).rpc("sop_coverage_command", { p_command: command, p_payload: payload });
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, error: "Procedure coverage needs the database upgrade 20261213800000 to be applied first." };
      if (code === "42501") return { success: false, error: "Only the process owner, backup or administrator can set the department." };
      return { success: false, error: command === "area.set" ? "The department could not be saved. Refresh and retry." : "Coverage could not be loaded. Retry." };
    }
    const data = coverageSchema.safeParse(result.data);
    if (!data.success) return { success: false, error: "Coverage could not be read." };
    if (command === "area.set") { try { revalidatePath("/tasks/procedures/coverage"); } catch { /* saved */ } }
    return { success: true, data: data.data };
  } catch { return { success: false, error: "The request could not be completed. Retry." }; }
}
