import type { EmailPayload, EmailResult } from "../communications/email.ts";
import { tradeError } from "./errors.ts";
import { DOC_TYPES, day, money, todayIst } from "./model.ts";

type Row = Record<string, any>;
type Answer = { data: unknown; error: { code?: string | null; message?: string | null; hint?: string | null } | null };
export type QuoteResult = { success: true; data: any } | { success: false; error: string };
export type QuoteDeps = { read: (id: string) => PromiseLike<Answer>; record: (payload: Row) => PromiseLike<Answer>; pdf: (d: Row, at: Date) => Promise<Uint8Array>; email: (m: EmailPayload) => Promise<EmailResult>; today?: string };

/** Sends the stored, approved terms. A document that is not approved, or is past its validity, is never sent. */
export async function emailQuote(deps: QuoteDeps, input: { id: string; to: string; requestId: string }): Promise<QuoteResult> {
  const read = await deps.read(input.id);
  if (read.error) return { success: false, error: tradeError(read.error).error };
  const d = read.data as Row;
  if (!["quotation", "proforma"].includes(d.doc_type) || !["approved", "sent"].includes(d.status)) return { success: false, error: `${d.doc_no} is not approved for sending.` };
  // The database refuses an expired document too, but only when the sending is recorded: the customer would have it by then.
  if (d.valid_until && d.valid_until < (deps.today ?? todayIst())) return { success: false, error: `${d.doc_no} expired on ${day(d.valid_until)}; make a new revision` };
  if (!d.show_money) return { success: false, error: "Your role cannot send this document." };
  const name = d.entity?.legal_name ?? d.unit?.name ?? "Dealer", label = DOC_TYPES[d.doc_type].label;
  // A repeated request carries the same key and the same file, so the provider delivers it once.
  const bytes = await deps.pdf(d, new Date(d.approved_at ?? d.created_at));
  const sent = await deps.email({ to: input.to, subject: `${label} ${d.doc_no} from ${name}`, text: `Dear ${d.party_name},\n\nPlease find ${label.toLowerCase()} ${d.doc_no} for ${money(d.grand_total)} attached.\n\nRegards,\n${name}`,
    attachments: [{ filename: `${d.doc_no.replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`, content: Buffer.from(bytes).toString("base64") }], idempotency_key: `trade-quote-${input.requestId}` });
  if (!sent.success) return { success: false, error: /not configured/.test(sent.error) ? "Email is not configured on this server. Print or share the PDF, then record how it was sent." : sent.uncertain || /idempoten/i.test(sent.error) ? "The connection broke while it was sent. It may have arrived." : "The email service did not accept the message. Nothing was recorded as sent." };
  const saved = await deps.record({ unit_id: d.unit.id, id: input.id, channel: "email", recipient: input.to, provider_ref: sent.id ?? sent.provider, request_id: input.requestId });
  return saved.error ? { success: false, error: "The email was accepted, but the record could not be saved. Record it as sent by email; do not send it again." } : { success: true, data: { message: `${d.doc_no} emailed to ${input.to}` } };
}
