"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const notificationIdSchema = z.string().guid("Select a valid notification.");

export async function markNotificationReadAction(notificationId: string) {
  try {
    const parsed = notificationIdSchema.safeParse(notificationId);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message ?? "Select a valid notification." };
    }

    await getSessionContext();
    const supabase = await createClient();
    const result = await supabase.rpc("mark_notification_read", {
      p_notification_id: parsed.data
    });
    if (result.error) throw result.error;

    revalidatePath("/notifications");
    revalidatePath("/", "layout");
    return { success: true };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not mark notification as read.") };
  }
}

/** FS-86: "I'm on it" on an act-now alert (stops its escalation). The database checks the alert is addressed to this person. */
export async function acknowledgeNotificationAction(notificationId: string): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const parsed = notificationIdSchema.safeParse(notificationId);
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Select a valid notification." };
    const context = await getSessionContext();
    if (context.dealerId) return { success: false, error: "This action is not permitted for your current session." };
    const supabase = await createClient();
    const result = await supabase.rpc("fs_comms", { p_command: "ack", p_payload: { notification_id: parsed.data } });
    if (result.error) return { success: false, error: result.error.message?.startsWith("AP: ") ? result.error.message.slice(4) : "Could not acknowledge this alert." };
    revalidatePath("/notifications");
    return { success: true };
  } catch {
    return { success: false, error: "Could not acknowledge this alert." };
  }
}
