"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { salesDemandRoles } from "@/lib/sales-demand";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const salesCommand = z.discriminatedUnion("command", [
  z.object({ command: z.literal("reference") }),
  z.object({ command: z.literal("reference.save"), source_name: z.string().trim().min(3).max(80) }),
  z.object({ command: z.literal("opportunity.create"), lead_id: z.string().guid(), customer_id: z.string().guid(), name: z.string().trim().min(2).max(100) })
]);

export async function salesDemandAction(input: z.input<typeof salesCommand>) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !salesDemandRoles.includes(context.role)) return { success: false as const, error: "You do not have access to sales demand." };
    const { command, ...payload } = salesCommand.parse(input);
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("sales_demand_command", { p_command: command, p_payload: payload });
    if (error) throw error;
    if (command === "reference.save") revalidatePath("/quotes/rates");
    if (command === "opportunity.create") revalidatePath("/crm");
    return { success: true as const, data };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Sales demand could not be updated.") };
  }
}

const formulaSignoff = z.object({
  template_id: z.string().guid(), fingerprint: z.string().regex(/^[a-f0-9]{32}$/),
  drawing_reference: z.string().trim().min(5).max(160), sample_reference: z.string().trim().min(5).max(160),
  note: z.string().trim().min(10).max(600),
  checks: z.object({ deductions: z.literal(true), glass: z.literal(true), hardware: z.literal(true), gaskets: z.literal(true) })
});

export async function recordFormulaSignoff(input: z.input<typeof formulaSignoff>) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin"].includes(context.role)) return { success: false as const, error: "Engineering sign-off requires an internal owner or admin." };
    const payload = formulaSignoff.parse(input);
    const { data, error } = await (await createClient()).rpc("configurator_engineering_command", { p_command: "signoff.record", p_payload: payload });
    if (error) throw error;
    revalidatePath(`/systems-configurator/templates/${payload.template_id}/formula`);
    revalidatePath("/systems-configurator/projects", "layout");
    return { success: true as const, data };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Engineering sign-off could not be saved.") };
  }
}
