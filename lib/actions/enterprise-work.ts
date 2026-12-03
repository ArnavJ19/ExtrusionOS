"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { manualNotificationSchema, manualTaskSchema } from "@/lib/validations/enterprise-work";

const inputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("task"), requestId: z.string().uuid(), record: manualTaskSchema }),
  z.strictObject({ kind: z.literal("notification"), requestId: z.string().uuid(), record: manualNotificationSchema }),
]);

const taskResult = z.object({ id: z.string().uuid(), title: z.string(), priority: z.string(), due_date: z.string().nullable(), assigned_to: z.string().uuid().nullable() });
const notificationResult = z.object({ id: z.string().uuid(), title: z.string(), severity: z.string(), body: z.string().nullable() });

export async function saveEnterpriseWorkAction(input: unknown) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin"].includes(context.role)) {
      return { success: false as const, error: "Only owners and admins can manage enterprise work." };
    }
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false as const, error: parsed.error.issues[0]?.message ?? "Check the record details." };
    }
    const { kind, requestId, record } = parsed.data;
    const db = await createClient();
    const result = await db.rpc(kind === "task" ? "create_manual_task" : "publish_manual_notification", {
      p_request: requestId,
      p_record: record,
    });
    if (result.error) throw result.error;
    const data = (kind === "task" ? taskResult : notificationResult).parse(result.data);
    revalidatePath("/settings/enterprise");
    revalidatePath(kind === "task" ? "/tasks" : "/notifications");
    return { success: true as const, data };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not confirm the save. Retry the same details.") };
  }
}
