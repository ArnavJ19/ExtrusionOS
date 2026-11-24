"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { nitridingSchema } from "@/lib/validations/nitriding";
import { getErrorMessage } from "@/lib/utils/errors";

export async function recordDieNitridingAction(requestId: string, dieId: string, input: unknown) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin", "production_manager", "factory_manager"].includes(context.role))
      return { success: false as const, error: "Only production management can record nitriding" };
    const ids = z.object({ requestId: z.string().uuid(), dieId: z.string().uuid() }).safeParse({ requestId, dieId });
    const parsed = nitridingSchema.safeParse(input);
    if (!ids.success || !parsed.success) return { success: false as const, error: !parsed.success ? parsed.error.issues[0].message : "Invalid die or retry identifier" };
    const db = await createClient();
    const result = await db.rpc("record_die_nitriding_atomic", { p_request: ids.data.requestId, p_die: ids.data.dieId, p_payload: parsed.data });
    if (result.error) throw result.error;
    if (!z.string().uuid().safeParse(result.data).success) throw Error("Nitriding save could not be confirmed. Check the die history before retrying.");
    revalidatePath(`/dies/${dieId}`);
    revalidatePath("/dies");
    revalidatePath("/die-intelligence");
    return { success: true as const, id: result.data as string };
  } catch (error) { return { success: false as const, error: getErrorMessage(error, "Could not record nitriding") }; }
}
