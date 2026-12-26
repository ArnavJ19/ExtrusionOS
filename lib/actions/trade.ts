"use server";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { tradeError } from "@/lib/trade/errors";
import { readEnquiry } from "@/lib/trade/ai-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { providerStatus } from "@/lib/communications/delivery-server";
import { whatsAppConfig } from "@/lib/communications/whatsapp-cloud";
import { deliverTradeMessages } from "@/lib/trade/messages-server";
import { sendTradeDocument } from "@/lib/trade/send";

export type TradeAction = { success: true; data: any } | { success: false; error: string; code?: string; hint?: string };
const commandSchema = z.object({ command: z.string().regex(/^[a-z]{2,12}\.[a-z_]{2,20}$/), payload: z.record(z.string(), z.unknown()), requestId: z.string().guid() }).strict();
/** Views a screen may refresh from the browser. Each is limited again by the database to the person's rights. */
const LIVE_VIEWS = ["products", "customers", "vendors", "sections", "scan", "lot.get", "stock", "locations", "approval.status", "replenish.sources", "docs", "doc.get", "customer.ledger", "omalco.incoming", "omalco.customers", "outbox", "offline.pack", "offline.slips", "audit.rack", "recent.lines", "order.tell", "pieces"] as const;
const readSchema = z.object({ view: z.enum(LIVE_VIEWS), params: z.record(z.string(), z.unknown()) }).strict();

/** The only write path. The request key makes a retried click harmless; prices, stock and rights are checked in the database. */
export async function tradeCommandAction(input: unknown): Promise<TradeAction> {
  const parsed = commandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "Review the entry." };
  try {
    await getSessionContext();
    const client = await createClient();
    const { command, payload, requestId } = parsed.data;
    const { data, error } = await client.rpc("trade_command", { p_command: command, p_payload: { ...payload, request_id: requestId } as never });
    if (error) {
      if (error.code === "42501") await client.rpc("trade_report_denied", { p_command: command }).then(() => undefined, () => undefined);
      return { success: false, ...tradeError(error) };
    }
    if (!command.endsWith(".preview")) try { revalidatePath("/ims", "layout"); if (command.startsWith("dealer.")) revalidatePath("/dealers", "layout"); } catch { /* the next navigation reloads */ }
    // A message this step queued leaves at once; the scheduled sender is the second chance.
    if ((/^(quote|order|sale|payment|approval|message|offline|chat)\./.test(command) || command === "ai.approve") && !command.endsWith(".preview") && (whatsAppConfig() || providerStatus().email)) after(async () => { try { await deliverTradeMessages(createAdminClient(), 10); } catch { /* it stays queued */ } });
    return { success: true, data };
  } catch { return { success: false, error: "The result is not confirmed. Try the same button again; it will not be recorded twice." }; }
}

export async function tradeReadAction(input: unknown): Promise<TradeAction> {
  const parsed = readSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "That information is not available here." };
  try {
    await getSessionContext();
    const { data, error } = await (await createClient()).rpc("trade_read", { p_view: parsed.data.view, p_params: parsed.data.params as never });
    return error ? { success: false, ...tradeError(error) } : { success: true, data };
  } catch { return { success: false, error: "The information could not be read. Try again." }; }
}

/** Lets the configured model read an enquiry. It returns text only; the database resolves sections, stock and prices. */
export async function readEnquiryWithAiAction(id: string): Promise<TradeAction> {
  if (!z.string().guid().safeParse(id).success) return { success: false, error: "Choose an enquiry." };
  await getSessionContext();
  const result = await readEnquiry(id);
  if (result.success) try { revalidatePath("/ims", "layout"); } catch { /* reloads on navigation */ }
  return result;
}

/** Emails an approved quotation or proforma to the address the person typed, and records it only when the provider accepted it. */
export async function emailTradeDocumentAction(input: unknown): Promise<TradeAction> {
  const parsed = z.object({ id: z.string().guid(), to: z.string().trim().email("Enter a valid email address").max(160), requestId: z.string().guid() }).strict().safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the entry." };
  await getSessionContext();
  const result = await sendTradeDocument(parsed.data);
  if (result.success) try { revalidatePath("/ims", "layout"); } catch { /* reloads on navigation */ }
  return result;
}
