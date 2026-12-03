"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { heatRecallReleaseRoles, heatRecallRoles } from "@/lib/workflow/heat-recall";

type FormState = { ok: boolean; message: string };
const uuid = z.string().uuid();
const note = z.string().trim().min(8).max(1000);
const reference = z.string().trim().min(5).max(500);
const quantity = z.string().trim().regex(/^\d{1,9}(\.\d{1,3})?$/).transform(Number);
const action = z.discriminatedUnion("command", [
  z.object({ command: z.literal("policy"), role: z.enum(heatRecallReleaseRoles), notificationOwner: uuid, reference }),
  z.object({ command: z.literal("confirm"), chemistry: uuid, invoice: z.string().trim().min(1).max(100), reference, reason: note.min(10) }),
  z.object({ command: z.literal("start_rework"), recall: uuid, hold: uuid, reason: note, process: z.enum(["re_age", "re_cut", "re_finish", "other"]) }),
  z.object({ command: z.literal("complete_rework"), recall: uuid, hold: uuid, reason: note, good: quantity, rejected: quantity, loss: quantity, cost: quantity,
    pieces: z.union([quantity.pipe(z.number().int()), z.literal("")]).optional(), metres: z.union([quantity, z.literal("")]).optional() }),
  z.object({ command: z.literal("release"), recall: uuid, hold: uuid, reason: note }),
  z.object({ command: z.literal("scrap"), recall: uuid, hold: uuid, reason: note, weighed: quantity }),
  z.object({ command: z.literal("close"), recall: uuid, reason: note, cause: note, corrective: note }),
]);

export async function heatRecallAction(_state: FormState, form: FormData): Promise<FormState> {
  const fields = Object.fromEntries(form);
  const request = action.safeParse(fields);
  const heat = uuid.safeParse(fields.heat);
  if (!request.success || !heat.success) return { ok: false, message: "Check the required recall evidence and quantities." };
  try {
    const context = await getSessionContext();
    if (context.dealerId || !heatRecallRoles.includes(context.role)) return { ok: false, message: "Your role cannot manage heat recalls." };
    const client = await createClient();
    const data = request.data;
    const result = await (() => {
      if (data.command === "policy") return client.rpc("approve_heat_recall_policy", {
        p_role: data.role, p_notification_owner: data.notificationOwner, p_reference: data.reference,
      });
      if (data.command === "confirm") return client.rpc("confirm_heat_rejection_and_contain", {
        p_heat: heat.data, p_chemistry: data.chemistry, p_invoice: data.invoice, p_trace_reference: data.reference, p_reason: data.reason,
      });
      const payload: Record<string, string | number> = { reason: data.reason };
      if (data.command === "start_rework") payload.process = data.process;
      if (data.command === "complete_rework") {
        Object.assign(payload, { good_kg: data.good, rejected_kg: data.rejected, loss_kg: data.loss, cost_inr: data.cost });
        if (typeof data.pieces === "number") payload.good_pieces = data.pieces;
        if (typeof data.metres === "number") payload.good_metres = data.metres;
      }
      if (data.command === "scrap") payload.weighed_kg = data.weighed;
      if (data.command === "close") Object.assign(payload, { root_cause: data.cause, corrective_action: data.corrective });
      return client.rpc("heat_recall_disposition", {
        p_recall: data.recall, p_hold: "hold" in data ? data.hold : null, p_command: data.command, p_payload: payload,
      });
    })();
    if (result.error) return { ok: false, message: result.error.message };
    revalidatePath("/foundry/" + heat.data + "/recall");
    revalidatePath("/foundry/" + heat.data);
    return { ok: true, message: "Recall evidence recorded." };
  } catch {
    return { ok: false, message: "Reload the heat recall to check whether the change was recorded." };
  }
}
