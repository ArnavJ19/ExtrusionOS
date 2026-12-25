// FS-48: WhatsApp Business through Meta's official Cloud API (server only). Template messages with body parameters
// and quick-reply buttons, webhook signature checks (X-Hub-Signature-256) and webhook parsing. Configured by:
//   WHATSAPP_ACCESS_TOKEN      system-user token for the WhatsApp Business account
//   WHATSAPP_PHONE_NUMBER_ID   the sending number's id
//   WHATSAPP_APP_SECRET        the Meta app secret (signs webhook calls)
//   WHATSAPP_VERIFY_TOKEN      any long random string, also entered in the Meta webhook settings
//   WHATSAPP_API_BASE          optional, defaults to https://graph.facebook.com/v21.0
import { createHmac, timingSafeEqual } from "node:crypto";

export type WhatsAppConfig = { token: string; phoneNumberId: string; base: string };
/** `document` is a file already uploaded with uploadMedia; the template must have a document header. */
export type TemplateMessage = { to: string; template: { name: string; language: string }; params: string[]; buttons?: string[]; document?: { id: string; filename: string } };
/** `uncertain`: the connection broke after the message left, so WhatsApp may have it. Such a message must not be sent again without a person's decision. */
export type WhatsAppSendResult = { ok: true; id: string } | { ok: false; error: string; permanent: boolean; uncertain?: boolean };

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
  if (message.document) components.push({ type: "header", parameters: [{ type: "document", document: { id: message.document.id, filename: message.document.filename.slice(0, 200) } }] });
  if (message.params.length) components.push({ type: "body", parameters: message.params.map(text => ({ type: "text", text: templateText(text) })) });
  (message.buttons ?? []).forEach((payload, index) => components.push({ type: "button", sub_type: "quick_reply", index: String(index), parameters: [{ type: "payload", payload: payload.slice(0, 256) }] }));
  return { messaging_product: "whatsapp", recipient_type: "individual", to: message.to, type: "template",
    template: { name: message.template.name, language: { code: message.template.language || "en" }, ...(components.length ? { components } : {}) } };
}

// Error codes Meta documents as not worth retrying (bad parameters, missing or paused template, not a WhatsApp user,
// outside the customer-service window, recipient blocked the business).
const PERMANENT = new Set([100, 131008, 131009, 131021, 131026, 131047, 131051, 132000, 132001, 132005, 132007, 132012, 132015, 132016, 133010]);

/** True when the request cannot have reached the other side: no address, or nobody listening. */
export function neverLeft(error: unknown) {
  const code = (error as { cause?: { code?: string }; code?: string })?.cause?.code ?? (error as { code?: string })?.code;
  return ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"].includes(code ?? "");
}
export const sendTemplate = (config: WhatsAppConfig, message: TemplateMessage, fetcher: typeof fetch = fetch) => post(config, templateBody(message), fetcher);
/** Free text. WhatsApp takes it only within 24 hours of the customer's last message; the database checks that before it hands the text over. */
export const sendText = (config: WhatsAppConfig, to: string, text: string, fetcher: typeof fetch = fetch) => post(config, { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: false, body: text.slice(0, 4096) } }, fetcher);
/** A file with a short text, under the same 24-hour rule. */
export const sendDocument = (config: WhatsAppConfig, to: string, document: { id: string; filename: string }, caption: string, fetcher: typeof fetch = fetch) => post(config, { messaging_product: "whatsapp", recipient_type: "individual", to, type: "document", document: { id: document.id, filename: document.filename.slice(0, 200), caption: caption.slice(0, 1024) } }, fetcher);

async function post(config: WhatsAppConfig, payload: unknown, fetcher: typeof fetch): Promise<WhatsAppSendResult> {
  try {
    const response = await fetcher(`${config.base}/${config.phoneNumberId}/messages`, {
      method: "POST", headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" }, body: JSON.stringify(payload)
    });
    const body = await response.json().catch(() => ({})) as { messages?: { id?: string }[]; error?: { message?: string; code?: number } };
    const id = body.messages?.[0]?.id;
    if (response.ok && id) return { ok: true, id };
    const code = body.error?.code ?? 0;
    const permanent = PERMANENT.has(code) || (response.status >= 400 && response.status < 500 && response.status !== 429 && response.status !== 408);
    return { ok: false, error: `WhatsApp ${response.status}${code ? ` (${code})` : ""}: ${body.error?.message ?? "no message id returned"}`.slice(0, 300), permanent, ...(!permanent && !code && (response.ok || response.status >= 500) ? { uncertain: true } : {}) };
  } catch (error) {
    return { ok: false, error: `WhatsApp request failed: ${error instanceof Error ? error.message : "network error"}`.slice(0, 300), permanent: false, ...(neverLeft(error) ? {} : { uncertain: true }) };
  }
}

/** Fetches a file a customer sent. Only WhatsApp's own servers are asked, and never more than `max` bytes are taken. */
export async function fetchMedia(config: WhatsAppConfig, id: string, max: number, fetcher: typeof fetch = fetch): Promise<{ ok: true; bytes: Uint8Array; mime: string } | { ok: false; error: string; permanent: boolean }> {
  try {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) return { ok: false, error: "The file has no usable number", permanent: true };
    const headers = { authorization: `Bearer ${config.token}` }, about = await fetcher(`${config.base}/${id}`, { headers, signal: AbortSignal.timeout(25_000) });
    const info = await about.json().catch(() => ({})) as { url?: string; mime_type?: string; file_size?: number };
    if (!about.ok || !info.url) return { ok: false, error: `WhatsApp file ${about.status}`, permanent: [400, 404, 410].includes(about.status) };
    const url = new URL(info.url), local = /^http:\/\/127\.0\.0\.1(:\d+)?/.test(config.base) && url.hostname === "127.0.0.1";
    if (!local && (url.protocol !== "https:" || !/(^|\.)(facebook\.com|fbcdn\.net|fbsbx\.com|whatsapp\.net|whatsapp\.com)$/.test(url.hostname))) return { ok: false, error: "The file is not on WhatsApp's servers", permanent: true };
    if (Number(info.file_size) > max) return { ok: false, error: "The file is too large", permanent: true };
    const file = await fetcher(url, { headers, redirect: "error", signal: AbortSignal.timeout(25_000) }); if (!file.ok || !file.body) return { ok: false, error: `WhatsApp file ${file.status}`, permanent: false };
    const parts: Uint8Array[] = []; let size = 0;
    for await (const part of file.body as unknown as AsyncIterable<Uint8Array>) { size += part.length; if (size > max) return { ok: false, error: "The file is too large", permanent: true }; parts.push(part); }
    return { ok: true, bytes: new Uint8Array(Buffer.concat(parts)), mime: String(info.mime_type ?? "").split(";")[0].trim().toLowerCase() };
  } catch (error) { return { ok: false, error: `WhatsApp file failed: ${error instanceof Error ? error.message : "network error"}`.slice(0, 300), permanent: false }; }
}

/** Hands a file to WhatsApp and returns its id. The file is private to the sending number; no public link is made. */
export async function uploadMedia(config: WhatsAppConfig, file: { bytes: Uint8Array; filename: string; type: string }, fetcher: typeof fetch = fetch): Promise<WhatsAppSendResult> {
  try {
    const form = new FormData();
    form.set("messaging_product", "whatsapp"); form.set("type", file.type); form.set("file", new Blob([file.bytes as BlobPart], { type: file.type }), file.filename);
    const response = await fetcher(`${config.base}/${config.phoneNumberId}/media`, { method: "POST", headers: { authorization: `Bearer ${config.token}` }, body: form });
    const body = await response.json().catch(() => ({})) as { id?: string; error?: { message?: string; code?: number } };
    if (response.ok && body.id) return { ok: true, id: body.id };
    return { ok: false, error: `WhatsApp file ${response.status}: ${body.error?.message ?? "no file id returned"}`.slice(0, 300), permanent: response.status >= 400 && response.status < 500 && ![401, 408, 429].includes(response.status) };
  } catch (error) { return { ok: false, error: `WhatsApp file failed: ${error instanceof Error ? error.message : "network error"}`.slice(0, 300), permanent: false }; }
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
  context_id: string | null; at: string | null;
  /** The number id the message was sent to, the name the customer shows, the kind Meta gave it and the file that came with it. */
  to: string | null; name: string | null; type: string; media: { id: string; mime: string; name: string; size: number | null } | null };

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
      const file = kind === "media" && typeof m[m.type]?.id === "string" ? m[m.type] as Raw : null, who = (Array.isArray(value?.contacts) ? value.contacts as Raw[] : []).find(x => x?.wa_id === m.from)?.profile?.name;
      messages.push({ to: typeof value?.metadata?.phone_number_id === "string" ? value.metadata.phone_number_id : null, name: typeof who === "string" ? who.slice(0, 160) : null, type: String(m.type ?? ""),
        media: file ? { id: file.id, mime: String(file.mime_type ?? "").split(";")[0].trim().toLowerCase(), name: typeof file.filename === "string" ? file.filename.slice(0, 200) : ({ image: "Photo", audio: "Voice note", video: "Video", sticker: "Sticker" } as Record<string, string>)[m.type] ?? "File", size: Number.isFinite(file.file_size) ? file.file_size : null } : null,
        provider_message_id: m.id, from: m.from, kind, body: typeof body === "string" ? body.slice(0, 4096) : null,
        button_payload: typeof payload === "string" ? payload.slice(0, 256) : null, context_id: typeof m.context?.id === "string" ? m.context.id : null, at: unix(m.timestamp) });
    }
  }
  return { statuses, messages };
}
