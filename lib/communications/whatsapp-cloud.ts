// FS-48: WhatsApp Business through Meta's official Cloud API (server only). Template messages with body parameters
// and quick-reply buttons, webhook signature checks (X-Hub-Signature-256) and webhook parsing. Configured by:
//   WHATSAPP_ACCESS_TOKEN      system-user token for the WhatsApp Business account
//   WHATSAPP_PHONE_NUMBER_ID   the sending number's id
//   WHATSAPP_APP_SECRET        the Meta app secret (signs webhook calls)
//   WHATSAPP_VERIFY_TOKEN      any long random string, also entered in the Meta webhook settings
//   WHATSAPP_API_BASE          optional, defaults to https://graph.facebook.com/v21.0
import { createHmac, timingSafeEqual } from "node:crypto";

export type WhatsAppConfig = { token: string; phoneNumberId: string; base: string };
export type TemplateMessage = { to: string; template: { name: string; language: string }; params: string[]; buttons?: string[] };
export type WhatsAppSendResult = { ok: true; id: string } | { ok: false; error: string; permanent: boolean };

export function whatsAppConfig(env: Record<string, string | undefined> = process.env): WhatsAppConfig | null {
  const token = env.WHATSAPP_ACCESS_TOKEN?.trim(), phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!token || !phoneNumberId || !/^\d{5,25}$/.test(phoneNumberId)) return null;
  const base = (env.WHATSAPP_API_BASE?.trim() || "https://graph.facebook.com/v21.0").replace(/\/+$/, "");
  if (!/^https:\/\//.test(base) && !/^http:\/\/127\.0\.0\.1(:\d+)?/.test(base)) return null;
  return { token, phoneNumberId, base };
}

/** WhatsApp refuses template text with new lines, tabs or more than four spaces in a row, and caps a parameter. */
export function templateText(value: string, max = 1000) {
  const clean = value.replace(/[\r\n\t]+/g, " · ").replace(/ {4,}/g, "   ").trim();
  return (clean || "-").slice(0, max);
}

export function templateBody(message: TemplateMessage) {
  const components: unknown[] = [];
  if (message.params.length) components.push({ type: "body", parameters: message.params.map(text => ({ type: "text", text: templateText(text) })) });
  (message.buttons ?? []).forEach((payload, index) => components.push({ type: "button", sub_type: "quick_reply", index: String(index), parameters: [{ type: "payload", payload: payload.slice(0, 256) }] }));
  return { messaging_product: "whatsapp", recipient_type: "individual", to: message.to, type: "template",
    template: { name: message.template.name, language: { code: message.template.language || "en" }, ...(components.length ? { components } : {}) } };
}

// Error codes Meta documents as not worth retrying (bad parameters, missing or paused template, not a WhatsApp user,
// outside the customer-service window, recipient blocked the business).
const PERMANENT = new Set([100, 131008, 131009, 131021, 131026, 131047, 131051, 132000, 132001, 132005, 132007, 132012, 132015, 132016, 133010]);

export async function sendTemplate(config: WhatsAppConfig, message: TemplateMessage, fetcher: typeof fetch = fetch): Promise<WhatsAppSendResult> {
  try {
    const response = await fetcher(`${config.base}/${config.phoneNumberId}/messages`, {
      method: "POST", headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" }, body: JSON.stringify(templateBody(message))
    });
    const body = await response.json().catch(() => ({})) as { messages?: { id?: string }[]; error?: { message?: string; code?: number } };
    const id = body.messages?.[0]?.id;
    if (response.ok && id) return { ok: true, id };
    const code = body.error?.code ?? 0;
    const permanent = PERMANENT.has(code) || (response.status >= 400 && response.status < 500 && response.status !== 429 && response.status !== 408);
    return { ok: false, error: `WhatsApp ${response.status}${code ? ` (${code})` : ""}: ${body.error?.message ?? "no message id returned"}`.slice(0, 300), permanent };
  } catch (error) {
    return { ok: false, error: `WhatsApp request failed: ${error instanceof Error ? error.message : "network error"}`.slice(0, 300), permanent: false };
  }
}

/** Checks Meta's X-Hub-Signature-256 header (HMAC-SHA256 of the raw body with the app secret), in constant time. */
export function verifySignature(rawBody: string | Uint8Array, header: string | null, appSecret: string | undefined) {
  if (!appSecret || appSecret.length < 16 || !header || !header.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", appSecret).update(rawBody).digest("hex"));
  const actual = Buffer.from(header.slice(7));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function verifyChallenge(params: URLSearchParams, verifyToken: string | undefined) {
  if (!verifyToken || verifyToken.length < 16) return null;
  if (params.get("hub.mode") !== "subscribe") return null;
  const given = Buffer.from(params.get("hub.verify_token") ?? ""), wanted = Buffer.from(verifyToken);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  const challenge = params.get("hub.challenge") ?? "";
  return /^[A-Za-z0-9_-]{1,200}$/.test(challenge) ? challenge : null;
}

export type ParsedStatus = { provider_message_id: string; status: string; at: string | null; error: string | null };
export type ParsedMessage = { provider_message_id: string; from: string; kind: "text" | "button" | "interactive" | "media" | "other"; body: string | null; button_payload: string | null;
  context_id: string | null; at: string | null };

type Raw = Record<string, any>;
const unix = (value: unknown) => (typeof value === "string" && /^\d{9,11}$/.test(value) ? new Date(Number(value) * 1000).toISOString() : null);

/** The statuses and messages in one webhook call (other change types are ignored). */
export function parseWebhook(body: unknown): { statuses: ParsedStatus[]; messages: ParsedMessage[] } {
  const statuses: ParsedStatus[] = [], messages: ParsedMessage[] = [];
  const entries = (body as Raw)?.object === "whatsapp_business_account" && Array.isArray((body as Raw).entry) ? (body as Raw).entry as Raw[] : [];
  for (const entry of entries) for (const change of Array.isArray(entry?.changes) ? entry.changes as Raw[] : []) {
    if (change?.field !== "messages") continue;
    const value = change.value as Raw;
    for (const s of Array.isArray(value?.statuses) ? value.statuses as Raw[] : []) {
      if (typeof s?.id !== "string") continue;
      statuses.push({ provider_message_id: s.id, status: String(s.status ?? ""), at: unix(s.timestamp),
        error: Array.isArray(s.errors) && s.errors[0] ? `${s.errors[0].code ?? ""} ${s.errors[0].title ?? s.errors[0].message ?? ""}`.trim().slice(0, 300) : null });
    }
    for (const m of Array.isArray(value?.messages) ? value.messages as Raw[] : []) {
      if (typeof m?.id !== "string" || typeof m?.from !== "string") continue;
      const kind = m.type === "text" ? "text" : m.type === "button" ? "button" : m.type === "interactive" ? "interactive" : ["image", "document", "audio", "video", "sticker"].includes(m.type) ? "media" : "other";
      const body = m.type === "text" ? m.text?.body : m.type === "button" ? m.button?.text : m.type === "interactive" ? (m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title) : m[m.type]?.caption;
      const payload = m.type === "button" ? m.button?.payload : m.type === "interactive" ? (m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id) : null;
      messages.push({ provider_message_id: m.id, from: m.from, kind, body: typeof body === "string" ? body.slice(0, 4096) : null,
        button_payload: typeof payload === "string" ? payload.slice(0, 256) : null, context_id: typeof m.context?.id === "string" ? m.context.id : null, at: unix(m.timestamp) });
    }
  }
  return { statuses, messages };
}
