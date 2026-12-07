"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const price = { customer_id: z.string().guid(), batch_id: z.string().guid(), discount_percent: z.number().min(0).max(100) };
const inputSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("customers"), search: z.string().max(100) }),
  z.object({ command: z.literal("stock"), customer_id: price.customer_id, search: z.string().max(100), page: z.number().int().min(1) }),
  z.object({ command: z.literal("preview"), ...price }),
  z.object({ command: z.literal("post"), ...price, fingerprint: z.string().regex(/^[a-f0-9]{32}$/), request_id: z.string().guid(),
    vehicle_number: z.string().trim().min(4).max(20), eway_bill_number: z.string().trim().max(40).optional() }),
  z.object({ command: z.literal("price.save"), price_class: z.enum(["retail", "fabricator", "dealer"]), surcharge_per_kg: z.number().min(0).max(10000) }),
  z.object({ command: z.literal("discount.save"), role: z.enum(["owner", "admin"]), limit_percent: z.number().min(0).max(100) })
]);

export async function counterSaleAction(input: z.input<typeof inputSchema>) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin"].includes(context.role)) return { ok: false as const, error: "Counter sales require an internal owner or admin." };
    const { command, ...payload } = inputSchema.parse(input);
    const { data, error } = await (await createClient()).rpc("counter_sale_command", { p_command: command, p_payload: payload });
    if (error) throw error;
    if (command === "post") {
      for (const path of ["/orders", "/invoices", "/dispatches", "/inventory", "/insights/order-book", "/insights/metal-exposure"]) revalidatePath(path);
    }
    if (command.endsWith(".save")) revalidatePath("/quotes/counter-sales");
    return { ok: true as const, data };
  } catch (error) {
    return { ok: false as const, error: getErrorMessage(error, "Counter sale could not be processed.") };
  }
}
