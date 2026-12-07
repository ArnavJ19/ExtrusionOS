"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { metalStage, scrapWithdrawalRoles } from "@/lib/workflow/metal-materials";

const decimal = z.string().regex(/^\d{1,8}(\.\d{1,3})?$/);
const evidence = { request: z.string().guid(), kg: decimal, reference: z.string().trim().min(5).max(500) };
const form = z.discriminatedUnion("kind", [
  z.strictObject({ ...evidence, kind: z.literal("tolerance"), stage: metalStage, percent: decimal }),
  z.strictObject({ ...evidence, kind: z.literal("withdrawal"), lot: z.string().guid(), disposition: z.enum(["rework", "sale"]) })
]);

export async function recordMetalEvidenceAction(input: unknown) {
  try {
    const parsed = form.safeParse(input);
    if (!parsed.success) return { success: false as const, error: "Enter the weight and the document reference." };
    const value = parsed.data;
    const context = await getSessionContext();
    const allowed = value.kind === "tolerance" ? ["owner", "admin"] : scrapWithdrawalRoles;
    if (context.dealerId || !allowed.includes(context.role)) return { success: false as const, error: "This role cannot record the evidence." };
    const db = await createClient();
    const result = value.kind === "tolerance"
      ? await db.rpc("approve_metal_tolerance", { p_request: value.request, p_stage: value.stage, p_kg: value.kg,
        p_percent: value.percent, p_reference: value.reference })
      : await db.rpc("record_scrap_lot_outflow", { p_request: value.request, p_lot: value.lot, p_disposition: value.disposition,
        p_kg: value.kg, p_reference: value.reference });
    if (result.error) throw result.error;
    const confirmed = value.kind === "tolerance" ? z.number().int().positive().safeParse(result.data) : z.string().guid().safeParse(result.data);
    if (!confirmed.success) throw Error("Confirmation unavailable. Retry with the same evidence.");
    revalidatePath(value.kind === "tolerance" ? "/production/metal-balance" : `/foundry/scrap/${value.lot}`);
    return { success: true as const };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not confirm the evidence. Retry with the same details.") };
  }
}
