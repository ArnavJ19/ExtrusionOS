import { createHash } from "node:crypto";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { dateInput, exportDocumentKinds, identity, publicationKinds, type ServiceResult, type Statement } from "@/lib/customer-service/models";
import { registrationFileScope, type ServiceRpc, serviceRpc } from "@/lib/customer-service/server";
import { confidentialHeaders, serviceBucket, serviceFileError, serviceFileResponse, serviceStatementResponse } from "@/lib/customer-service/files";

const reads = z.discriminatedUnion("source", [
  z.object({ source: z.literal("customer"), kind: z.enum(["statement", "invoice", "pay", "file", "approval", "packing"]),
    order: identity.optional(), id: identity.optional() }),
  z.object({ source: z.literal("dealer"), kind: z.enum(["statement", "invoice"]), id: identity.optional() }),
  z.object({ source: z.literal("staff"), kind: z.literal("photo"), order: identity, id: identity,
    index: z.coerce.number().int().min(1).max(3) }),
  z.object({ source: z.literal("compliance"), kind: z.literal("download"), id: identity, version: z.coerce.number().int().positive() }),
  z.object({ source: z.literal("export"), kind: z.literal("file.download"), id: identity, file: identity })
]);

const downloadRpc: Record<string, ServiceRpc> = { customer: "fs_customer_service", dealer: "fs_dealer_service",
  staff: "fs_service_staff_orders", compliance: "fs_compliance_vault", export: "fs_commercial_register" };

export async function GET(request: Request) {
  const search = new URL(request.url).searchParams;
  const read = reads.safeParse(Object.fromEntries(search));
  const page = z.coerce.number().int().min(1).max(10000).safeParse(search.get("page") ?? 1);
  if (!read.success || !page.success) return serviceFileError(400);
  const { source, kind, ...input } = read.data;
  const payload = { ...input, order_id: "order" in input ? input.order : undefined, page: page.data };
  try {
    if (kind === "statement") {
      const dates = z.object({ from: dateInput.optional(), to: dateInput.optional() }).refine(
        range => !range.from || !range.to || range.from <= range.to).safeParse(Object.fromEntries(
        [...search].filter(([key, value]) => (key === "from" || key === "to") && value !== "")
      ));
      if (!dates.success) return Response.json({ error: "Choose a valid date range." }, { status: 400, headers: confidentialHeaders });
      const statement = await serviceRpc<Statement>(downloadRpc[source], "statement.export", dates.data);
      if (statement.error?.code === "22023") return Response.json({ error: "Choose a shorter date range." }, { status: 422, headers: confidentialHeaders });
      return statement.data ? serviceStatementResponse(statement.data) : serviceFileError(404);
    }
    const record = await serviceRpc(downloadRpc[source], kind, payload, source === "export" ? "export" : undefined);
    if (record.error || !record.data) return serviceFileError(404);
    return await serviceFileResponse(kind, record.data);
  } catch {
    return serviceFileError(503);
  }
}

const writes = z.discriminatedUnion("action", [
  z.object({ action: z.literal("customer.complaint"), order_id: identity, request: identity,
    text: z.string().trim().min(8).max(2000) }),
  z.object({ action: z.literal("staff.publish"), order_id: identity, request: identity,
    kind: z.enum(publicationKinds), label: z.string().trim().min(1).max(160) }),
  z.object({ action: z.literal("compliance.save"), id: identity, request: identity, owner: identity,
    version: z.coerce.number().int().nonnegative(), lead_days: z.coerce.number().int().min(1).max(365),
    title: z.string().trim().min(1).max(160), reference: z.string().trim().min(1).max(120), expires_on: dateInput }),
  z.object({ action: z.literal("export.document"), id: identity, request: identity, document: z.enum(exportDocumentKinds) })
]);

function recognisedType(bytes: Buffer) {
  if (bytes.subarray(0, 5).toString("ascii") === "%PDF-") return { extension: "pdf", mime: "application/pdf" };
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { extension: "jpg", mime: "image/jpeg" };
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { extension: "png", mime: "image/png" };
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") {
    return { extension: "webp", mime: "image/webp" };
  }
  return null;
}

const limitBytes = 4 * 1024 * 1024;
const uploadResult = (payload: ServiceResult, status = 200) => Response.json(payload, { status, headers: confidentialHeaders });
const reject = (message: string, status: number) => uploadResult({ success: false, message }, status);

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (request.headers.get("sec-fetch-site") === "cross-site") return reject("Use the form from the current application.", 403);
  if (origin) {
    const source = URL.parse(origin);
    if (!source || (origin !== new URL(request.url).origin && source.host !== request.headers.get("host"))) {
      return reject("Use the form from the current application.", 403);
    }
  }
  if (Number(request.headers.get("content-length")) > limitBytes + 8192) return reject("Choose files totalling no more than 4 MB.", 413);
  try {
    const form = await request.formData();
    const parsed = writes.safeParse(Object.fromEntries(form));
    if (!parsed.success) return reject(`Check ${String(parsed.error.issues[0]?.path[0] ?? "the upload")} and try again.`, 400);
    const { action, request: requestId, ...fields } = parsed.data;
    const complaint = action === "customer.complaint";
    const options = {
      "customer.complaint": { rpc: "fs_customer_service", folder: "complaint", prepare: "complaint.prepare", save: "complaint" },
      "staff.publish": { rpc: "fs_service_staff_orders", folder: "publication", prepare: "file.prepare", save: "file.publish" },
      "compliance.save": { rpc: "fs_compliance_vault", folder: "compliance", prepare: "prepare", save: "save" },
      "export.document": { rpc: "fs_commercial_register", folder: "export", prepare: "file.prepare", save: "file.record" }
    } as const;
    const job = options[action];
    const scope = await serviceRpc(job.rpc, job.prepare, fields, action === "export.document" ? "export" : undefined);
    const authorised = registrationFileScope.safeParse(scope.data);
    if (scope.error || !authorised.success) return reject("This upload is unavailable for the selected record.", 403);
    const files = form.getAll("upload").filter((file): file is File => file instanceof File && file.size > 0);
    if ((complaint ? files.length > 3 : files.length !== 1) || files.reduce((total, file) => total + file.size, 0) > limitBytes) {
      return reject(complaint ? "Choose up to three photos totalling no more than 4 MB." : "Choose one file no larger than 4 MB.", 413);
    }
    const uploads = [];
    for (const [index, file] of files.entries()) {
      const bytes = Buffer.from(await file.arrayBuffer());
      const type = recognisedType(bytes);
      if (!type || (complaint && type.extension === "pdf")) return reject("Choose a supported PDF, PNG, JPEG, or WebP file.", 400);
      const hex = createHash("sha256").update(requestId).update(String(index)).update(bytes).digest("hex");
      const name = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-");
      uploads.push({ bytes, type, path: `${authorised.data.company}/${job.folder}/${authorised.data.scope}/${name}.${type.extension}` });
    }
    if (uploads.length) {
      const bucket = createAdminClient().storage.from(serviceBucket);
      for (const file of uploads) {
        const uploaded = await bucket.upload(file.path, file.bytes, { contentType: file.type.mime, upsert: false, cacheControl: "0" });
        if (uploaded.error && (await bucket.info(file.path)).error) return reject("File storage is unavailable. Retry the same submission.", 503);
      }
    }
    const paths = uploads.map(f => f.path);
    const result = await serviceRpc<{ id: string; reference?: string }>(job.rpc, job.save,
      { ...fields, ...(complaint ? { id: requestId, photos: paths } : { path: paths[0] }) },
      action === "export.document" ? "export" : undefined);
    if (result.error || !result.data) {
      const display = result.error?.code === "22023" ? result.error.message : "The record could not be saved. Check the latest version and your access.";
      return reject(display, 409);
    }
    const message = complaint ? "Quality received your complaint and opened an NCR." :
      action === "staff.publish" ? "Customer file published." :
      action === "compliance.save" ? "Certificate version recorded." : "Export document uploaded for verification.";
    return uploadResult({ success: true, message, reference: result.data.reference });
  } catch {
    return reject("The upload could not be confirmed. Refresh the record before trying again.", 503);
  }
}
