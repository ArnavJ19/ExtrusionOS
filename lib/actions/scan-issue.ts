"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { canRunErpControl } from "@/lib/workflow/erp-control-roles";
import { createClient } from "@/lib/supabase/server";

export async function issueScannedBilletAction(jobId: string, _previous: string, data: FormData) {
  try {
    const session = await getSessionContext();
    if (session.dealerId || !canRunErpControl(session.role,"production_issue_billets")) return "You do not have permission to issue billets.";
    const db = await createClient();
    const result = await db.rpc("fs_issue_scanned_billet", {
      p_job:z.string().uuid().parse(jobId),p_label:z.string().trim().min(1).max(80).parse(data.get("label")),
    });
    if (result.error) return result.error.message.startsWith("AP: ") ? result.error.message.slice(4) : "The billet could not be issued.";
    revalidatePath(`/production/${jobId}`);
    revalidatePath("/foundry/billets");
    return String(result.data.message);
  } catch { return "Check the billet label and try again."; }
}
