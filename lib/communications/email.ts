import { isInternalStaffEmail } from "../auth/staff-logins.ts";
import { neverLeft } from "./whatsapp-cloud.ts";

export type EmailPayload = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Base64 file contents (FS-78 scheduled Excel reports); passed to Resend or the webhook as-is. */
  attachments?: { filename: string; content: string }[];
  /** Shown to the receiver in place of EMAIL_FROM's own name; the sending address stays EMAIL_FROM. */
  from_name?: string;
  reply_to?: string;
  headers?: Record<string, string>;
  /** The provider sends a message with the same key only once. */
  idempotency_key?: string;
};

export type EmailResult =
  | { success: true; provider: "webhook" | "resend"; id?: string | null }
  /** `uncertain`: the connection broke while it was sent; it may have left. */
  | { success: false; error: string; uncertain?: boolean };

export async function sendEmail(payload: EmailPayload): Promise<EmailResult> {
  // Username-only staff logins have an internal sign-in address that receives no mail.
  if (isInternalStaffEmail(payload.to)) return { success: false, error: "This staff member has no email address on file." };
  const webhookUrl = process.env.EMAIL_WEBHOOK_URL;
  const webhookSecret = process.env.EMAIL_WEBHOOK_SECRET;

  if (webhookUrl && webhookSecret) {
    try {
      const response = await fetch(webhookUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-email-webhook-secret": webhookSecret
        },
        body: JSON.stringify(payload)
      });

      const result = await response.json().catch(() => ({}));
      if (!response.ok) return { success: false, error: result.error ?? `Email webhook returned ${response.status}` };
      return { success: true, provider: "webhook", id: result.id ?? null };
    } catch (error) {
      return { success: false, error: getEmailError(error, "Email webhook request failed"), ...(neverLeft(error) ? {} : { uncertain: true }) };
    }
  }

  return sendEmailWithResend(payload);
}

export async function sendEmailWithResend(payload: EmailPayload): Promise<EmailResult> {
  if (isInternalStaffEmail(payload.to)) return { success: false, error: "This staff member has no email address on file." };
  const resendApiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!resendApiKey) return { success: false, error: "RESEND_API_KEY is not configured" };
  if (!from) return { success: false, error: "EMAIL_FROM is not configured" };

  const { from_name, idempotency_key, ...rest } = payload, address = from.match(/<([^<>]+)>/)?.[1] ?? from, shown = from_name?.replace(/["\\<>\r\n]/g, " ").trim();
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${resendApiKey}`,
        "content-type": "application/json",
        ...(idempotency_key ? { "idempotency-key": idempotency_key } : {})
      },
      body: JSON.stringify({ from: shown ? `"${shown}" <${address}>` : from, ...rest })
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok) return { success: false, error: result.message ?? `Resend returned ${response.status}` };
    return { success: true, provider: "resend", id: result.id ?? null };
  } catch (error) {
    return { success: false, error: getEmailError(error, "Resend request failed"), ...(neverLeft(error) ? {} : { uncertain: true }) };
  }
}

export async function sendInviteEmail(input: { to: string; fullName: string; companyName: string; inviteLink: string; expiresAt: string }) {
  const privacyLink = new URL("/privacy", input.inviteLink).href;
  return sendEmail({
    to: input.to,
    subject: `You're invited to ${input.companyName} on ExtrusionOS`,
    text: `Hello ${input.fullName},\n\nYou have been invited to ${input.companyName} on ExtrusionOS. Accept your invite before ${input.expiresAt}:\n${input.inviteLink}\n\nPrivacy notice\n${privacyLink}\n\nIf you were not expecting this invite, ignore this email.`,
    html: `<p>Hello ${escapeHtml(input.fullName)},</p><p>You have been invited to <strong>${escapeHtml(input.companyName)}</strong> on ExtrusionOS.</p><p><a href="${escapeHtml(input.inviteLink)}">Accept invite</a></p><p>This invite expires at ${escapeHtml(input.expiresAt)}.</p><p><a href="${escapeHtml(privacyLink)}">Privacy notice</a></p>`
  });
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] ?? char);
}

function getEmailError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}
