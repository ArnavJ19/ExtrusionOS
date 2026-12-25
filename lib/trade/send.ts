import "server-only";
import { sendEmail } from "@/lib/communications/email";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { createClient } from "@/lib/supabase/server";
import { tradeDocumentPdf } from "./pdf";
import { emailQuote, type QuoteResult } from "./quote-email";

export async function sendTradeDocument(input: { id: string; to: string; requestId: string }): Promise<QuoteResult> {
  try {
    const client = await createClient();
    return await emailQuote({
      read: id => client.rpc("trade_read", { p_view: "doc.get", p_params: { id } as never }),
      record: payload => client.rpc("trade_command", { p_command: "quote.sent", p_payload: payload as never }),
      pdf: (d, at) => tradeDocumentPdf(d as never, nodeFontLoader, { generatedAt: at }), email: sendEmail
    }, input);
  } catch { return { success: false, error: "The message could not be sent. Check the document before trying again." }; }
}
