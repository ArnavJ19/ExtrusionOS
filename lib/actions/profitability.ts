"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export async function acknowledgeProfitabilityAlertAction(input: unknown) {
  const alert = z.string().guid().safeParse(input);
  if (!alert.success) return { success: false as const, error: "Select a valid profitability alert." };
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin", "accounts"].includes(context.role)) {
      return { success: false as const, error: "Your role cannot acknowledge this alert." };
    }
    const client = await createClient();
    const { data, error } = await client.rpc("acknowledge_profitability_alert", { p_alert: alert.data });
    if (error?.code === "23503") return { success: false as const, error: "The profitability alert is unavailable." };
    if (error || data !== alert.data) throw Error("Acknowledgement unavailable");
    revalidatePath("/profitability");
    return { success: true as const, id: alert.data };
  } catch {
    return { success: false as const, error: "Could not confirm acknowledgement. Retry the same alert." };
  }
}
