"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { cycleProgrammeRoles } from "@/lib/workflow/cycle-count-programme";

type State = { ok: boolean; message: string };
const saveFields = z.object({
  location: z.string().trim().min(1).max(120),
  interval: z.coerce.number().int().min(1).max(365),
  first: z.string().date(),
  enabled: z.enum(["yes", "no"]),
});

export async function cycleCountProgrammeAction(_state: State, form: FormData): Promise<State> {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !cycleProgrammeRoles.includes(context.role)) {
      return { ok: false, message: "You cannot manage cycle-count schedules." };
    }
    const client = await createClient();
    const command = form.get("command");
    let message: string;
    if (command === "save") {
      const fields = saveFields.safeParse(Object.fromEntries(form));
      if (!fields.success) return { ok: false, message: "Check the rack, interval and first count date." };
      const saved = await client.rpc("save_cycle_count_schedule", {
        p_location: fields.data.location, p_interval: fields.data.interval, p_next_due: fields.data.first,
        p_enabled: fields.data.enabled === "yes",
      });
      if (saved.error) return { ok: false, message: saved.error.message };
      message = "Rack schedule recorded.";
    } else if (command === "run") {
      const opened = await client.rpc("open_due_cycle_counts");
      if (opened.error) return { ok: false, message: opened.error.message };
      const count = Number(opened.data);
      message = count === 1 ? "Opened one blind count." : "Opened " + count + " blind counts.";
    } else return { ok: false, message: "Choose a schedule action." };
    revalidatePath("/inventory/cycle-counts");
    revalidatePath("/tasks/assurance");
    return { ok: true, message };
  } catch {
    return { ok: false, message: "Reload the schedule to confirm whether the action was recorded." };
  }
}
