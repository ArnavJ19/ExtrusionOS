import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { providerStatus } from "@/lib/communications/delivery-server";
import { sendEmail } from "@/lib/communications/email";
import { whatsAppConfig } from "@/lib/communications/whatsapp-cloud";
import { deliverMessages, type MessageSummary } from "./messages";
import { tradeDocumentPdf } from "./pdf";

/** Sends the dealers' queued messages. Only what is configured on this server is claimed, so nothing is lost or marked failed. */
export async function deliverTradeMessages(admin: SupabaseClient, limit = 20): Promise<MessageSummary> {
  const config = whatsAppConfig(), email = providerStatus().email ? sendEmail : null; if (!config && !email) return { sent: 0, failed: 0, errors: [] };
  return deliverMessages({ config, email, limit, pdf: d => tradeDocumentPdf(d as never, nodeFontLoader), call: async (command, payload) => { const r = await admin.rpc("trade_message_worker", { p_command: command, p_payload: payload }); if (r.error) throw new Error(`${command}: ${r.error.message}`); return r.data as any; } });
}
