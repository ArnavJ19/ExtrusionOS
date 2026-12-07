"use server";

import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { GO_LIVE_READINESS_PATH, goLiveEvidenceInput } from "@/lib/go-live/readiness";
import { createClient } from "@/lib/supabase/server";

export async function recordGoLiveEvidenceAction(input: unknown) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin"].includes(context.role)) {
    return { success: false as const, error: "An owner or administrator must record this check." };
  }

  const parsed = goLiveEvidenceInput.safeParse(input);
  if (!parsed.success) return { success: false as const, error: "Enter a valid check, date and evidence reference." };

  const { id, previousId, checkKey, passed, checkedOn, reference } = parsed.data;
  const db = await createClient();
  const { data, error } = await db.rpc("record_go_live_evidence", {
    p_id: id, p_previous_id: previousId, p_check_key: checkKey, p_passed: passed, p_checked_on: checkedOn, p_reference: reference
  });

  if (error?.code === "40001") return { success: false as const, error: "This check changed. Reload the page and review the latest result." };
  if (error?.code === "22023") return { success: false as const, error: "Check the date and evidence reference, then try again." };
  if (error || data !== id) return { success: false as const, error: "The result could not be confirmed. Retry with the same details." };

  revalidatePath(GO_LIVE_READINESS_PATH);
  return { success: true as const };
}
