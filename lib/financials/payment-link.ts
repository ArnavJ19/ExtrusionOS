import { createHmac, timingSafeEqual } from "node:crypto";

const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function signature(invoiceId: string, secret: string) {
  return createHmac("sha256", secret).update(`extrusionos:invoice-upi:v1:${invoiceId}`).digest("base64url");
}

export function invoicePaymentLink(invoiceId: string, origin = process.env.FINANCE_PAY_LINK_ORIGIN, secret = process.env.FINANCE_PAY_LINK_SECRET) {
  if (!ID.test(invoiceId) || !origin || !secret || secret.length < 32) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return new URL(`/pay/${invoiceId}.${signature(invoiceId, secret)}`, url.origin).href;
  } catch {
    return null;
  }
}

export function validateInvoicePaymentToken(token: string, secret = process.env.FINANCE_PAY_LINK_SECRET) {
  const [id, signed, extra] = token.split(".");
  if (!secret || secret.length < 32 || !ID.test(id) || !signed || extra !== undefined || !/^[A-Za-z0-9_-]{43}$/.test(signed)) return null;
  return timingSafeEqual(Buffer.from(signed), Buffer.from(signature(id, secret))) ? id : null;
}
