import { createHash } from "node:crypto";
import { z } from "zod";

export type GstProviderMode = "sandbox" | "production";
export const ewayOperations = ["generate_eway", "update_part_b", "extend_eway", "cancel_eway"] as const;
export type GstOperation = "generate_irn" | typeof ewayOperations[number];

export function gstProviderConfiguration(companyId: string, env: Record<string, string | undefined> = process.env) {
  const mode = env.GST_PROVIDER_MODE;
  const token = env.GST_PROVIDER_TOKEN?.trim();
  if ((mode !== "sandbox" && mode !== "production") || !token || env.GST_PROVIDER_COMPANY_ID?.trim() !== companyId) return null;
  try {
    const url = new URL(mode === "sandbox" ? env.GST_PROVIDER_SANDBOX_URL ?? "" : env.GST_PROVIDER_PRODUCTION_URL ?? "");
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
    return { mode, url, token } as const;
  } catch { return null; }
}

export const ewayProviderReceiptSchema = z.object({
  number: z.string().regex(/^\d{12}$/),
  issued_at: z.string().datetime({ offset: true }),
  valid_until: z.string().datetime({ offset: true }),
  state: z.enum(["active", "cancelled"]),
  vehicle: z.string().regex(/^[0-9A-Z]{4,15}$/).nullable(),
});

const providerSchema = z.object({
  mode: z.enum(["sandbox", "production"]),
  operation: z.enum(["generate_irn", ...ewayOperations]),
  request_id: z.string().regex(/^[a-f0-9]{64}$/),
  document_number: z.string().min(1).max(100),
  irn: z.record(z.string(), z.unknown()).optional(),
  eway: ewayProviderReceiptSchema.optional(),
});

export async function submitGstDocument(
  config: NonNullable<ReturnType<typeof gstProviderConfiguration>>,
  companyId: string,
  operation: GstOperation,
  recordId: string,
  documentNumber: string,
  details: object,
  fetcher = fetch,
) {
  const requestId = createHash("sha256").update(JSON.stringify([companyId, config.mode, operation, recordId, details])).digest("hex");
  const response = await fetcher(config.url, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
    headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json", "idempotency-key": requestId },
    body: JSON.stringify({ mode: config.mode, operation, request_id: requestId, document_number: documentNumber, details }),
  });
  if (!response.ok) throw new Error(`GST provider returned HTTP ${response.status}. Review the provider log before retrying.`);
  const result = providerSchema.safeParse(await response.json());
  if (!result.success || result.data.request_id !== requestId || result.data.mode !== config.mode
    || result.data.operation !== operation || result.data.document_number !== documentNumber
    || (operation === "generate_irn" ? !result.data.irn : !result.data.eway)) {
    throw new Error("The GST provider returned a response for a different document or operation.");
  }
  return result.data;
}
