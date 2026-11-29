"use server";

import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { masterChange, masterDecision } from "@/lib/database/master-contracts";
import { decideMasterChange } from "@/lib/database/master-data";
import { getErrorMessage } from "@/lib/utils/errors";

export type MasterChangeState = { message: string; ok: boolean };

async function requireMasterAdmin() {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin"].includes(context.role)) {
    throw new Error("Only owners and administrators can review master changes.");
  }
}

export async function requestMasterChange(_: MasterChangeState, form: FormData): Promise<MasterChangeState> {
  try {
    await requireMasterAdmin();
    const input = masterChange.safeParse({
      master_id: form.get("master_id"), field: form.get("field"), value: form.get("value"), reason: form.get("reason")
    });
    if (!input.success) return { ok: false, message: input.error.issues[0]?.message ?? "Check the proposed value." };
    await decideMasterChange("request", input.data);
    revalidatePath("/settings/master-cleanup");
    return { ok: true, message: "Change requested. A different administrator can review it." };
  } catch (error) {
    return { ok: false, message: getErrorMessage(error, "The change request could not be recorded.") };
  }
}

export async function reviewMasterChange(_: MasterChangeState, form: FormData): Promise<MasterChangeState> {
  try {
    await requireMasterAdmin();
    const input = masterDecision.safeParse({ id: form.get("id"), command: form.get("command") });
    if (!input.success) return { ok: false, message: "Choose a valid review decision." };
    const receipt = await decideMasterChange(input.data.command, { id: input.data.id });
    revalidatePath("/settings/master-cleanup");
    revalidatePath("/customers/[id]", "page");
    revalidatePath("/profiles/[id]", "page");
    return { ok: true, message: receipt.status === "approved" ? "Approved change applied to the master." : "Request rejected." };
  } catch (error) {
    return { ok: false, message: getErrorMessage(error, "The review decision could not be recorded.") };
  }
}
