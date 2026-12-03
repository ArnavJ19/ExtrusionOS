"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { canLoadDispatch, loadingGateSchema } from "@/lib/dispatches/loading-gate";

export async function dispatchLoadingAction(input: unknown) {
  const request = z.object({
    dispatchId: z.string().uuid(),
    page: z.number().int().min(1).max(100000),
    command: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("refresh") }),
      z.object({ kind: z.literal("approve") }),
      z.object({ kind: z.literal("scan"), code: z.string().trim().min(1).max(200) }),
      z.object({ kind: z.literal("unload"), scanId: z.string().uuid(), reason: z.string().trim().min(5).max(300) }),
    ]),
  }).safeParse(input);
  if (!request.success) return { success: false as const, error: "Check the dispatch, label, or unloading reason." };
  try {
    const context = await getSessionContext();
    if (!canLoadDispatch(context.role, context.dealerId)) return { success: false as const, error: "Dispatch loading is unavailable for your role." };
    const { dispatchId, page, command } = request.data;
    const client = await createClient();
    const result = await (() => {
      switch (command.kind) {
        case "approve": return client.rpc("approve_existing_dispatch_manifest", { p_dispatch: dispatchId });
        case "scan": return client.rpc("scan_dispatch_bundle", { p_dispatch: dispatchId, p_code: command.code });
        case "unload": return client.rpc("remove_dispatch_bundle_scan", { p_dispatch: dispatchId, p_scan: command.scanId, p_reason: command.reason });
        case "refresh": return null;
      }
    })();
    if (result?.error) return { success: false as const, error: result.error.message };
    if (command.kind !== "refresh") revalidatePath("/dispatches/" + dispatchId + "/load");
    const gate = await client.rpc("get_dispatch_loading_gate", { p_dispatch: dispatchId, p_page: page });
    const parsed = loadingGateSchema.safeParse(gate.data);
    if (gate.error || !parsed.success) {
      return { success: false as const, error: "Refresh the manifest to confirm the current loading status." };
    }
    return { success: true as const, gate: parsed.data };
  } catch {
    return { success: false as const, error: "Loading confirmation is unavailable. Refresh the manifest before retrying." };
  }
}
