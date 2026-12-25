"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { tradeError } from "@/lib/trade/errors";

const schema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("destination"), payload: z.object({ order_id: z.string().guid(), site_id: z.string().guid() }).strict() }).strict(),
  z.object({ command: z.literal("review"), payload: z.object({ receipt_id: z.string().guid(), note: z.string().trim().min(5, "Write what you found and agreed.").max(500) }).strict() }).strict(),
]);
/** Omalco's side of a dealer order: the store it goes to, and the check of what the dealer reported. Roles are checked in the database. */
export async function dealerSupplyAction(input: unknown): Promise<{ success: true; message: string } | { success: false; error: string }> {
  const parsed = schema.safeParse(input); if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  try {
    const session = await getSessionContext(); if (session.dealerId) return { success: false, error: "Omalco records this." };
    const { data, error } = await (await createClient()).rpc("dealer_supply_command", { p_command: parsed.data.command, p_payload: parsed.data.payload as never });
    if (error) return { success: false, error: tradeError(error).error };
    try { revalidatePath("/dispatches", "layout"); revalidatePath("/orders", "layout"); revalidatePath("/ims", "layout"); } catch { /* the next navigation reloads */ }
    return { success: true, message: (data as { message?: string } | null)?.message ?? "Saved" };
  } catch { return { success: false, error: "The result is not confirmed. Refresh the page before trying again." }; }
}
