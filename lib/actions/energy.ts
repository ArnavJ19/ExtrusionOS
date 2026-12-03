"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { energyCommandInput } from "@/lib/validations/energy";

const sourceReply = z.object({ id: z.string().uuid(), default_rate_per_unit: z.number() });
const readingReply = z.object({
  id: z.string().uuid(), rate_per_unit: z.number(), consumption: z.number(), total_cost: z.number(), cost_per_kg: z.number().nullable(),
});

export async function applyEnergyCommandAction(input: unknown) {
  const parsed = energyCommandInput.safeParse(input);
  if (!parsed.success) {
    return { success: false as const, error: parsed.error.issues[0]?.message ?? "Check the energy details." };
  }
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin", "production_manager"].includes(context.role)) {
      return { success: false as const, error: "Your role cannot change energy records." };
    }
    const { command, request, ...payload } = parsed.data;
    const client = await createClient();
    const { data, error } = await client.rpc("apply_energy_command", { p_request: request, p_command: command, p_payload: payload });
    if (error) {
      const message = error.code === "23505" ? "A source with this name already exists. Select it or use its rate control."
        : error.code === "40001" ? "The rate changed since you opened this record. Refresh and review it."
        : getErrorMessage(error, "Could not save the energy change.");
      return { success: false as const, error: message };
    }
    revalidatePath("/energy");
    if (command === "record_reading" || command === "reading_rate") {
      revalidatePath("/expenses");
      return { success: true as const, kind: "reading" as const, data: readingReply.parse(data) };
    }
    return { success: true as const, kind: "source" as const, data: sourceReply.parse(data) };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not confirm the energy change. Retry the same request.") };
  }
}
