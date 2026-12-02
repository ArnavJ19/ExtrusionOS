import { createHash, createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

export type ServiceRpc = "portal_self_service_command" | "fs_customer_service" | "fs_service_staff_orders" |
  "fs_dealer_service" | "fs_dealer_service_admin" | "fs_compliance_vault" | "fs_customer_integration_admin" | "fs_commercial_register";

export async function serviceRpc<T>(rpc: ServiceRpc, command: string, payload: Record<string, unknown>, kind?: "export" | "tender") {
  const client = await createClient();
  const { data, error } = await client.rpc(rpc, { p_command: command, p_payload: payload, ...(kind ? { p_kind: kind } : {}) });
  return { data: (data ?? null) as T | null, error };
}

export const apiToken = /^eos_cust_[A-Za-z0-9_-]{43}$/;
export const serviceToken = () => `eos_cust_${randomBytes(32).toString("base64url")}`;
export const serviceHash = (token: string) => createHash("sha256").update(token).digest("hex");
export const registrationFileScope = z.object({ company: z.string().uuid(),
  scope: z.string().regex(/^[0-9a-f-]{36}(?:\/[0-9a-f-]{36})?$/) }).strict();

function urlWithHttps(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.port && !url.username && !url.password && !url.hash && url.hostname.includes(".")) return url;
  } catch { /* The URL is invalid. */ }
  return null;
}

export function verifiedPaymentUrl(value: string) {
  const url = urlWithHttps(value);
  if (!url) return null;
  const origins = (process.env.FS_CUSTOMER_PAYMENT_ORIGINS ?? "").split(",").map(s => s.trim());
  return origins.includes(url.origin) ? url.href : null;
}

const destinationsSchema = z.array(z.object({ company: z.string().uuid(), customer: z.string().uuid(),
  label: z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/), url: z.string().max(1500) }).strict());

export function webhookDestinations(company: string, customer: string) {
  if (!webhookRoot()) return [];
  try {
    const configured = destinationsSchema.parse(JSON.parse(process.env.FS_CUSTOMER_WEBHOOK_DESTINATIONS ?? "[]"));
    return configured.filter(d => d.company === company && d.customer === customer && urlWithHttps(d.url) !== null);
  } catch {
    return [];
  }
}

function webhookRoot() {
  const root = process.env.FS_CUSTOMER_WEBHOOK_SIGNING_KEY?.trim();
  return root && root.length >= 32 ? root : null;
}

export function webhookSigningSecret(subscription: string) {
  const root = webhookRoot();
  return root ? createHmac("sha256", root).update(`customer-webhook-v1:${subscription}`).digest("hex") : null;
}
