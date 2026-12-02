"use server";

import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { authorityCommands } from "@/lib/workflow/approval-authority";

export async function approvalAuthorityAction(command: string, payload: unknown) {
  if (!Object.hasOwn(authorityCommands, command)) return { success: false as const, error: "Choose an authority action." };
  const parsed = authorityCommands[command as keyof typeof authorityCommands].safeParse(payload);
  if (!parsed.success) return { success: false as const, error: parsed.error.issues[0].message };
  const staff = await getSessionContext();
  if (staff.dealerId || !["owner", "admin", "accounts", "sales_manager"].includes(staff.role)) {
    return { success: false as const, error: "Approval authority is unavailable for this role." };
  }
  const db = await createClient();
  const { data, error } = await db.rpc("fs_authority", { p_command: command, p_payload: parsed.data });
  if (error) return { success: false as const, error: getErrorMessage(error, "Approval authority is unavailable.") };
  if (["save_rule", "retire_rule", "delegate", "revoke_delegation"].includes(command)) {
    revalidatePath("/settings/authority");
    revalidatePath("/tasks/approvals");
  }
  return { success: true as const, data };
}
