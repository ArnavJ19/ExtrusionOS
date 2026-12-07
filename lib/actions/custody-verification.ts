"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const balance = z.string().regex(/^\d{1,12}(\.\d{1,3})?$/);
const base = { id: z.string().guid(), requestId: z.string().guid(), signedOn: z.string().date(), evidence: z.string().trim().min(10).max(2000),
  weight: balance, pieces: z.string().regex(/^\d{1,10}$/) };
const inputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("billet"), available: balance }),
  z.strictObject({ ...base, kind: z.literal("finished"), latestEventId: z.string().guid().nullable(), custody: z.string().min(1).max(300), length: balance })
]);

export async function verifyCustodyOpeningAction(input: unknown) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin", "inventory_manager"].includes(context.role)) {
      return { success: false as const, error: "Stores management must sign the reconciliation." };
    }
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { success: false as const, error: "Enter the measured quantities and the count sheet or source document." };
    const value = parsed.data;
    const db = await createClient();
    const result = await db.rpc("review_signed_opening_count", { p_kind: value.kind, p_record: value.id, p_request: value.requestId,
      p_signed_on: value.signedOn, p_document: value.evidence, p_measured: {
        kg: value.weight, pieces: value.pieces, ...(value.kind === "billet" ? { available_kg: value.available }
          : { length_m: value.length, custody: value.custody, latest_event_id: value.latestEventId })
      } });
    if (result.error) throw result.error;
    const outcome = z.object({ id: z.string().guid(), state: z.enum(["reconciled", "discrepancy"]) }).parse(result.data);
    revalidatePath(value.kind === "billet" ? "/inventory/billet-reconciliation" : `/inventory/stock-balances/${value.id}`);
    revalidatePath("/settings/data-health");
    return { success: true as const, state: outcome.state };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not verify the opening") };
  }
}
