"use server";
import { getSessionContext } from "@/lib/auth";
import { createContractClient } from "@/lib/supabase/server";
import { masterCleanupResult, masterCleanupSchema } from "@/lib/workflow/master-cleanup";
import { readContract } from "@/lib/database/contract-result";
import { getErrorMessage } from "@/lib/utils/errors";
import { invalidateMasterPicker } from "@/lib/data/master-pickers";
export async function masterCleanupAction(input: unknown) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin"].includes(context.role)) return { success: false as const, error: "Only company administrators can consolidate masters." };
    const parsed = masterCleanupSchema.safeParse(input);
    if (!parsed.success) return { success: false as const, error: parsed.error.issues[0]?.message ?? "Check the master comparison." };
    const parsedInput = parsed.data;
    const { command, ...payload } = parsedInput;
    const client = await createContractClient();
    const result = parsedInput.command === "duplicates.list" && parsedInput.entity_type !== "vendors"
      ? await client.rpc("fs_master_duplicate_candidates", { p_entity: parsedInput.entity_type, p_search: parsedInput.search, p_page: parsedInput.page })
      : await client.rpc("master_cleanup_command", { p_command: command, p_payload: payload });
    const data = readContract(result, masterCleanupResult, "Master consolidation");
    if (parsedInput.command === "review.approve") {
      if (parsedInput.entity_type === "customers") invalidateMasterPicker(context.companyId, "customers");
      if (parsedInput.entity_type === "aluminium_profiles") invalidateMasterPicker(context.companyId, "profiles");
    }
    return { success: true as const, data };
  } catch (error) { return { success: false as const, error: getErrorMessage(error, "The consolidation could not be confirmed. Reload its review queue.") }; }
}
