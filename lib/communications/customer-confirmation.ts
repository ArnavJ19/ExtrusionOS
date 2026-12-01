import { createHash, createHmac } from "node:crypto";
import { z } from "zod";

export const confirmationTokenSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const confirmationCodeSchema = z.string().regex(/^\d{6}$/);
export const confirmationKinds = ["quote", "delivery"] as const;
export type ConfirmationKind = typeof confirmationKinds[number];

export const confirmationRoles = {
  quote: ["owner", "admin", "sales_manager", "sales"],
  delivery: ["owner", "admin", "factory_manager", "dispatch_manager", "dispatch"],
};

export function customerDocumentOrigin(value = process.env.CUSTOMER_DOCUMENT_ORIGIN) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

export function customerTokenSecret() {
  const secret = process.env.CUSTOMER_DOCUMENT_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

export function confirmationTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function confirmationCodeHash(token: string, code: string, secret: string) {
  return createHmac("sha256", secret).update(`customer-confirmation:v1:${token}:${code}`).digest("hex");
}

export const confirmationSnapshotSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("quote"), number: z.string(), issuer: z.string(), customer: z.string(), revision: z.number(),
    valid_until: z.string().nullable(), total: z.number(), payment_terms: z.string().nullable(),
    delivery_terms: z.string().nullable(), terms: z.string().nullable(),
    lines: z.array(z.object({
      description: z.string(), pieces: z.number().nullable(), kg: z.number().nullable(), length_m: z.number().nullable(),
      finish: z.string().nullable(), taxable: z.number().nullable(),
    })),
  }),
  z.object({
    kind: z.literal("delivery"), number: z.string(), issuer: z.string(), customer: z.string(), order: z.string(),
    vehicle: z.string().nullable(), bundles: z.number(), kg: z.number(),
  }),
]);
export type ConfirmationSnapshot = z.infer<typeof confirmationSnapshotSchema>;
