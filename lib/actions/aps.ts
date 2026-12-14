"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { apsCommandSchema } from "@/lib/workflow/aps";

type Result = { success: true; data: unknown } | { success: false; error: string };
const KNOWN = [/frozen schedule[^.]*\.[^.]*/i, /different manager[^.]*/i, /Record the decision note/i, /already \w+/i, /reason for the change[^)]*\)/i,
  /Give a start and a later end/i, /Choose an active machine/i, /whole hours/i, /Only a scheduled slot can be rescheduled/i, /Configure a matching machine[^.]*/i,
  /overlaps a planned maintenance[^.]*/i, /incompatible with this press[^.]*/i, /die is away[^.]*/i, /open breakdown/i, /factory closure/i];

/** Company and role come from the session; the database rechecks every role and the slot's feasibility. */
export async function apsAction(input: unknown): Promise<Result> {
  const parsed = apsCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the request." };
  try {
    const context = await getSessionContext();
    if (context.dealerId || !can(context.role, "read", "production")) return { success: false, error: "You do not have permission for this action." };
    const { command, ...payload } = parsed.data;
    const result = await (await createClient()).rpc("aps_command", { p_command: command, p_payload: payload });
    if (result.error) {
      const code = result.error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, error: "Schedule control needs the database upgrade 20261213900000 to be applied first." };
      const known = KNOWN.map(r => result.error!.message.match(r)?.[0]).find(Boolean);
      if (known) return { success: false, error: known };
      if (code === "42501") return { success: false, error: "Your role cannot do this." };
      if (code === "23505") return { success: false, error: "This slot already has a pending request." };
      return { success: false, error: "The planning request could not be completed. Refresh and retry." };
    }
    if (command !== "forecast.load" && command !== "requests.list") { try { revalidatePath("/production/aps"); } catch { /* recorded */ } }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "The request could not be completed. Retry." }; }
}
