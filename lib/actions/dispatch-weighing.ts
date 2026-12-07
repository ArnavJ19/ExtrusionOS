"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { DOCUMENT_WEIGH_APPROVERS } from "@/lib/dispatches/weighing";
import { createClient } from "@/lib/supabase/server";

export async function approveDispatchWeighingAction(
  target: { id: string; version: string },
  _previous: string,
  data: FormData,
): Promise<string> {
  try {
    const actor = await getSessionContext();
    if (actor.dealerId || !DOCUMENT_WEIGH_APPROVERS.includes(actor.role)) return "Only a responsible manager can approve manual weighing.";
    const input = z.object({
      id: z.string().guid(),
      version: z.string().regex(/^[0-9a-f]{32}$/),
      reason: z.string().trim().min(10).max(500),
    }).safeParse({ ...target, reason: data.get("reason") });
    if (!input.success) return "Enter a weighing approval reason of 10 to 500 characters.";
    const { id, version, reason } = input.data;
    const client = await createClient();
    const result = await client.rpc("fs_approve_document_weighing", { p_session_id: id, p_version: version, p_reason: reason });
    if (result.error) return result.error.message.startsWith("AP: ") ? result.error.message.slice(4) : "Weighing approval could not be recorded.";
    revalidatePath("/dispatches/[id]", "page");
    revalidatePath("/dispatches/gate");
    revalidatePath("/vendors/purchasing/receipts/[id]", "page");
    revalidatePath("/foundry/scrap-sales/[id]", "page");
    return "Manual readings approved.";
  } catch {
    return "Weighing approval could not be confirmed. Refresh the page before retrying.";
  }
}
