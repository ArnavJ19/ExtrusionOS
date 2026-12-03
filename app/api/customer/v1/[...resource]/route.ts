import { z } from "zod";
import { apiToken, serviceHash } from "@/lib/customer-service/server";
import { confidentialHeaders, serviceFileResponse } from "@/lib/customer-service/files";
import { identity } from "@/lib/customer-service/models";
import { createAdminClient } from "@/lib/supabase/admin";

const documents = z.enum(["invoice","packing","file"]);
const apiError = (status: number, message: string, retryAfter?: number) => Response.json({ error: message }, {
  status, headers: { ...confidentialHeaders, ...(status === 401 ? { "WWW-Authenticate": "Bearer" } : {}),
    ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) }
});

export async function GET(request: Request, { params }: { params: Promise<{ resource: string[] }> }) {
  const bearer = request.headers.get("authorization")?.match(/^Bearer ([^ ]+)$/i)?.[1];
  if (!bearer || !apiToken.test(bearer)) return apiError(401, "A valid customer API key is required.");
  const [base, order, section, kind, doc, ...excess] = (await params).resource;
  const page = z.coerce.number().int().min(1).max(10000).safeParse(new URL(request.url).searchParams.get("page") ?? 1);
  if (!page.success) return apiError(400, "Choose a valid page.");
  const orderId = identity.safeParse(order).data;
  const docId = identity.safeParse(doc).data;
  const documentKind = documents.safeParse(kind).data;
  let resource: string | undefined;
  if ((base === "orders" || base === "dispatches") && order === undefined) resource = base;
  if (base === "orders" && orderId && section === undefined) resource = "order";
  if (base === "orders" && orderId && section === "documents" && documentKind && docId && excess.length === 0) resource = documentKind;
  if (!resource) return apiError(404, "Resource unavailable.");
  try {
    const { data, error } = await createAdminClient().rpc("fs_customer_api_request", {
      p_hash: serviceHash(bearer), p_resource: resource, p_id: orderId ?? null, p_doc: docId ?? null, p_page: page.data
    });
    if (error || !data) return apiError(503, "Customer API temporarily unavailable.");
    if (data.status === 401) return apiError(401, "A valid customer API key is required.");
    if (data.status === 429) return apiError(429, "Request limit reached.", Number(data.retry_after) || 1);
    if (data.status !== 200) return apiError(data.status === 400 ? 400 : 404, "Resource unavailable.");
    if (documentKind) return await serviceFileResponse(documentKind, data.data);
    return Response.json(data.data, { headers: confidentialHeaders });
  } catch {
    return apiError(503, "Customer API temporarily unavailable.");
  }
}
