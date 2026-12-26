import { sendDocument, sendTemplate, sendText, uploadMedia, type WhatsAppConfig, type WhatsAppSendResult } from "../communications/whatsapp-cloud.ts";
import type { EmailPayload, EmailResult } from "../communications/email.ts";

// Messages of the dealers. The database decides what is sent, to whom and whether it is still true; this sends each item once and reports back.
// When nobody can know whether a message arrived, that is what is reported: it is never sent again without a person's decision.
type Row = Record<string, any>;
export type MessageSummary = { sent: number; failed: number; errors: string[] };
type Item = { id: string; channel?: "whatsapp" | "email"; phone?: string; email?: string; from?: string | null; template?: string; language?: string; params?: string[]; text?: string; subject?: string; thread?: string; dealer?: string; document?: Row | null };
export type MessageDeps = { config: WhatsAppConfig | null; email?: ((m: EmailPayload) => Promise<EmailResult>) | null; limit: number; pdf: (d: Row) => Promise<Uint8Array>; call: (command: string, payload: Row) => Promise<any>; fetcher?: typeof fetch };

async function sendOne(deps: MessageDeps, m: Item, leaving: () => void): Promise<WhatsAppSendResult> {
  const filename = m.document ? `${String(m.document.doc_no).replace(/[^A-Za-z0-9-]+/g, "-")}.pdf` : "", bytes = m.document ? await deps.pdf(m.document) : null;
  if (m.channel === "email") {
    if (!deps.email) return { ok: false, error: "Email is not configured on this server", permanent: false };
    leaving();
    const r = await deps.email({ to: m.email!, subject: m.subject ?? "Your enquiry", text: m.text ?? "", from_name: m.dealer, reply_to: m.from ?? undefined, idempotency_key: m.id, ...(m.thread ? { headers: { "In-Reply-To": m.thread, References: m.thread } } : {}), ...(bytes ? { attachments: [{ filename, content: Buffer.from(bytes).toString("base64") }] } : {}) });
    return r.success ? { ok: true, id: r.id ?? `email:${m.id}` } : { ok: false, error: r.error, permanent: false, uncertain: r.uncertain };
  }
  if (!deps.config) return { ok: false, error: "WhatsApp is not configured on this server", permanent: false };
  // A dealer with an own number answers from it; the others use the common one.
  const config = m.from ? { ...deps.config, phoneNumberId: m.from } : deps.config; let document: { id: string; filename: string } | undefined;
  if (bytes) { const up = await uploadMedia(config, { bytes, filename, type: "application/pdf" }, deps.fetcher); if (!up.ok) return { ok: false, error: up.error, permanent: up.permanent }; document = { id: up.id, filename }; }
  leaving();
  if (m.template) return sendTemplate(config, { to: m.phone!, template: { name: m.template, language: m.language ?? "en" }, params: (m.params ?? []).map(String), document }, deps.fetcher);
  return document ? sendDocument(config, m.phone!, document, m.text ?? "", deps.fetcher) : sendText(config, m.phone!, m.text ?? "", deps.fetcher);
}

export async function deliverMessages(deps: MessageDeps): Promise<MessageSummary> {
  const out: MessageSummary = { sent: 0, failed: 0, errors: [] }, channels = [deps.config ? "whatsapp" : null, deps.email ? "email" : null].filter(Boolean); let items: Item[];
  try { items = await deps.call("claim", { limit: deps.limit, channels }) ?? []; } catch (e) { return { ...out, errors: [e instanceof Error ? e.message : "claim failed"] }; }
  for (const m of items) {
    let left = false;
    try {
      const r = await sendOne(deps, m, () => { left = true; });
      await deps.call("mark", r.ok ? { id: m.id, ok: true, provider_ref: r.id } : { id: m.id, ok: false, error: r.error, permanent: r.permanent, ...(r.uncertain ? { uncertain: true } : {}) });
      if (r.ok) out.sent++; else out.failed++;
    } catch (e) {
      out.failed++; out.errors.push(e instanceof Error ? e.message : "message failed");
      await deps.call("mark", { id: m.id, ok: false, error: left ? "The answer of the message service was lost. It may have arrived." : "The message could not be prepared", ...(left ? { uncertain: true } : {}) }).catch(() => undefined);
    }
  }
  return out;
}
