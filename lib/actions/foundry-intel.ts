"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { adviceRequestSchema, adviseCharge, advisorInputsSchema, type Advice } from "@/lib/foundry/charge-advisor";
import { READ_COMMANDS, foundryIntelCommandSchema } from "@/lib/workflow/foundry-intel";

type Result<T = unknown> = { success: true; data: T } | { success: false; error: string };
const KNOWN = [/Heat cost is incomplete:[^\n]*/i, /already costed[^.]*/i, /already carries a metal value/i, /purchase bill/i, /different person[^.]*/i,
  /no longer awaiting a decision/i, /total no more than 100/i, /Charge material is unavailable[^.]*/i, /Choose an alloy/i, /credit is given only once/i];
const MIGRATION = "Foundry costing and the charge advisor need the database upgrade 20261213950000 to be applied first.";

function explain(error: { code?: string; message: string }): string {
  if (["PGRST202", "42883", "42P01"].includes(error.code ?? "")) return MIGRATION;
  const known = KNOWN.map((r) => error.message.match(r)?.[0]).find(Boolean);
  if (known) return known;
  if (error.code === "42501") return "Your role cannot do this.";
  if (error.code === "23505") return "That record already exists.";
  return "The request could not be completed. Refresh and retry.";
}

/** Company and role come from the session; the database rechecks every role, and prices reach only owner, admin and accounts. */
export async function foundryIntelAction(input: unknown): Promise<Result> {
  const parsed = foundryIntelCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId) return { success: false, error: "You do not have permission for this action." };
    const { command, ...payload } = parsed.data;
    const result = await (await createClient()).rpc("foundry_intel_command", { p_command: command, p_payload: payload });
    if (result.error) return { success: false, error: explain(result.error) };
    if (!READ_COMMANDS.has(command)) {
      try { revalidatePath("/foundry/costing"); revalidatePath("/foundry/charge-advisor"); } catch { /* recorded */ }
    }
    return { success: true, data: result.data };
  } catch { return { success: false, error: "The request could not be completed. Retry." }; }
}

/** Reads the advisor inputs for the alloy and runs the recommendation on the server. */
export async function chargeAdviceAction(input: unknown): Promise<Result<Advice>> {
  const parsed = adviceRequestSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const context = await getSessionContext();
    if (context.dealerId) return { success: false, error: "You do not have permission for this action." };
    const result = await (await createClient()).rpc("foundry_intel_command", { p_command: "advisor.inputs", p_payload: { alloy: parsed.data.alloy } });
    if (result.error) return { success: false, error: explain(result.error) };
    const inputs = advisorInputsSchema.safeParse(result.data);
    if (!inputs.success) return { success: false, error: "The advisor inputs could not be read." };
    return { success: true, data: adviseCharge(inputs.data, parsed.data) };
  } catch { return { success: false, error: "The request could not be completed. Retry." }; }
}
