import "server-only";
import { sendEmail } from "@/lib/communications/email";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { createClient } from "@/lib/supabase/server";
import { tradeError } from "./errors";
import { DOC_TYPES, money } from "./model";
import { tradeDocumentPdf } from "./pdf";

type Result = { success: true; data: any } | { success: false; error: string };
/** Sends the stored, approved terms. A document that is not approved, or is past its validity, is never sent. */
export async function sendTradeDocument(input: { id: string; to: string; requestId: string }): Promise<Result> {
  try {
    const client = await createClient(), read = await client.rpc("trade_read", { p_view: "doc.get", p_params: { id: input.id } as never });
    if (read.error) return { success: false, error: tradeError(read.error).error };
    const d = read.data as any;
    if (!["quotation", "proforma"].includes(d.doc_type) || !["approved", "sent"].includes(d.status)) return { success: false, error: `${d.doc_no} is not approved for sending.` };
    if (!d.show_money) return { success: false, error: "Your role cannot send this document." };
    const name = d.entity?.legal_name ?? d.unit?.name ?? "Dealer", label = DOC_TYPES[d.doc_type].label, bytes = await tradeDocumentPdf(d, nodeFontLoader);
    const sent = await sendEmail({ to: input.to, subject: `${label} ${d.doc_no} from ${name}`, text: `Dear ${d.party_name},\n\nPlease find ${label.toLowerCase()} ${d.doc_no} for ${money(d.grand_total)} attached.\n\nRegards,\n${name}`,
      attachments: [{ filename: `${d.doc_no.replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`, content: Buffer.from(bytes).toString("base64") }] });
    if (!sent.success) return { success: false, error: /not configured/.test(sent.error) ? "Email is not configured on this server. Print or share the PDF, then record how it was sent." : "The email service did not accept the message. Nothing was recorded as sent." };
    const saved = await client.rpc("trade_command", { p_command: "quote.sent", p_payload: { unit_id: d.unit.id, id: input.id, channel: "email", recipient: input.to, provider_ref: sent.id ?? sent.provider, request_id: input.requestId } as never });
    return saved.error ? { success: false, error: "The email was accepted, but the record could not be saved. Record it as sent by email; do not send it again." } : { success: true, data: { message: `${d.doc_no} emailed to ${input.to}` } };
  } catch { return { success: false, error: "The message could not be sent. Check the document before trying again." }; }
}
