"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const retestSchema = z.strictObject({ sampleId: z.string().uuid(), requestId: z.string().uuid(), reason: z.string().trim().min(8).max(300) });

export async function startQualitySampleRetestAction(input: unknown) {
  try {
    const session = await getSessionContext();
    if (session.dealerId || !["owner", "admin", "quality"].includes(session.role)) {
      return { success: false as const, error: "Quality permission is required to start a retest." };
    }
    const parsed = retestSchema.safeParse(input);
    if (!parsed.success) return { success: false as const, error: "Enter an explanation of 8 to 300 characters for the retest." };
    const { sampleId, requestId, reason } = parsed.data;
    const db = await createClient();
    const { data, error } = await db.rpc("start_quality_sample_retest", { p_sample_id: sampleId, p_request_id: requestId, p_reason: reason });
    if (error) throw error;
    const id = z.string().uuid().parse(data);
    revalidatePath(`/quality/samples/${sampleId}`);
    revalidatePath("/quality/samples");
    return { success: true as const, id };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "The retest could not be started.") };
  }
}
