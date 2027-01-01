"use server";

import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PENDING_COMMANDS, PENDING_PATHS, type PendingGateway } from "@/lib/fs-pending/commands";

export type PendingResult<T = unknown> = { success: true; data: T } | { success: false; error: string };
const refused = (error: string): PendingResult<never> => ({ success: false, error });

function friendly(error: { code?: string; message?: string }) {
  const code = error.code ?? "", message = error.message ?? "";
  if (["PGRST202", "42883", "42P01"].includes(code)) return "This feature is not available yet. Existing workflows remain available.";
  if (message.startsWith("AP: ")) return message.slice(4);
  if (code === "42501") return message && !/permission denied|not permitted/i.test(message) ? message : "Your role cannot do this, or the record is not in your company.";
  if (code === "23514" && !/violates/.test(message)) return message;
  if (["23505", "23514", "23503", "22P02", "22007", "22008", "22003", "22023"].includes(code)) return "The details conflict with the current record. Reload and review it again.";
  return "The request could not be completed. Check your connection and retry.";
}

/** One allow-listed entry for the gateways in lib/fs-pending/commands. The database rechecks the person, role and company. */
export async function fsPendingAction(gateway: string, command: string, payload: unknown = {}): Promise<PendingResult> {
  const commands = Object.hasOwn(PENDING_COMMANDS, gateway) ? (PENDING_COMMANDS as Record<string, Record<string, { input: import("zod").ZodType; output: import("zod").ZodType; read?: true }>>)[gateway] : undefined;
  const entry = commands && Object.hasOwn(commands, command) ? commands[command] : undefined;
  if (!entry) return refused("Unknown request.");
  const input = entry.input.safeParse(payload ?? {});
  if (!input.success) return refused(input.error.issues[0]?.message ?? "Review the details.");
  const context = await getSessionContext();
  if (context.dealerId || ["dealer_admin", "dealer_staff"].includes(context.role)) return refused("This is for factory staff.");
  try {
    const result = await (await createClient()).rpc(gateway, { p_command: command, p_payload: input.data });
    if (result.error) return refused(friendly(result.error));
    if (!entry.read) { try { revalidatePath(PENDING_PATHS[gateway as PendingGateway], "layout"); } catch { /* the saved change stands; the next visit reloads */ } }
    const output = entry.output.safeParse(result.data);
    if (!output.success) return refused(entry.read ? "The answer could not be verified, so nothing is shown. Reload to retry." : "The change was saved, but its confirmation could not be read. Reload before trying again.");
    return { success: true, data: output.data };
  } catch {
    return refused("The request could not be completed. Check your connection and retry.");
  }
}
