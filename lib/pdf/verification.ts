import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { customerDocumentOrigin, customerTokenSecret } from "../communications/customer-confirmation.ts";

export const verificationKinds = ["quote", "invoice", "challan", "packing-list", "credit-note",
  "test-certificate", "gate-pass", "scrap-invoice", "payment-voucher", "statement", "rate-card", "job-work-challan", "system-quote"] as const;
const referenceSchema = z.tuple([z.enum(verificationKinds), z.string().guid(), z.string().guid(), z.number().int().positive()]);
type Reference = z.infer<typeof referenceSchema>;

function signature(encoded: string, secret: string) {
  return createHmac("sha256", secret).update(`extrusionos:printed-document:v1:${encoded}`).digest("base64url");
}

export function documentVerificationLink(reference: Reference, origin = customerDocumentOrigin(), secret = customerTokenSecret()) {
  if (!origin || !secret || !referenceSchema.safeParse(reference).success) return null;
  const encoded = Buffer.from(JSON.stringify(reference)).toString("base64url");
  return new URL(`/verify-document/${encoded}.${signature(encoded, secret)}`, origin).href;
}

export function parseDocumentVerification(token: string, secret = customerTokenSecret()): Reference | null {
  if (!secret || token.length > 320) return null;
  const [encoded, signed, extra] = token.split(".");
  if (!encoded || !signed || extra !== undefined || !/^[A-Za-z0-9_-]+$/.test(encoded) || !/^[A-Za-z0-9_-]{43}$/.test(signed)) return null;
  if (!timingSafeEqual(Buffer.from(signed), Buffer.from(signature(encoded, secret)))) return null;
  try {
    return referenceSchema.parse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

export function readPrintedDocumentLink(value: string, origin = customerDocumentOrigin(), secret = customerTokenSecret()) {
  if (!origin) return null;
  const url = URL.parse(value);
  const token = url?.pathname.match(/^\/verify-document\/([^/]+)$/)?.[1];
  if (!url || url.origin !== origin || url.username || url.password || url.search || url.hash || !token) return null;
  return parseDocumentVerification(token, secret);
}
