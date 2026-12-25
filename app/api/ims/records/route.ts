import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { shipmentEvidenceMime } from "@/lib/dispatches/shipment-evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { can, type TradeContext } from "@/lib/trade/model";
import { tradeError } from "@/lib/trade/errors";
import { tradeRead } from "@/lib/trade/server";
export const dynamic = "force-dynamic";
const BUCKET = "trade-evidence", MAX = 4 * 1024 * 1024, uuid = z.string().guid(), no = (error: string, status: number) => NextResponse.json({ error }, { status });
/** Saves a licence, return or policy with its file. The database decides who may, and the path must lie in the dealer's own folder. */
export async function POST(request: Request) {
  try {
    const session = await getSessionContext(); if (Number(request.headers.get("content-length")) > MAX + 16384) return no("Choose a file under 4 MB.", 413); const form = await request.formData(), unit = uuid.safeParse(form.get("unit_id")), key = uuid.safeParse(form.get("request_id")), file = form.get("file"); if (!unit.success || !key.success) return no("Review the entry.", 400);
    const ctx = await tradeRead<TradeContext>("context", { unit_id: unit.data }); if (!ctx.ok || !ctx.data.unit || !can(ctx.data, "finance")) return no("Your role at this dealer does not allow this.", 403);
    const fields = Object.fromEntries(["kind", "title", "number", "authority", "period", "issued_on", "valid_to", "remind_days", "note", "replaces_id", "not_applicable"].flatMap(k => { const v = String(form.get(k) ?? "").trim(); return v ? [[k, v.slice(0, 500)]] : []; })), bucket = createAdminClient().storage.from(BUCKET); let path = "", stored: Record<string, unknown> = {};
    if (file instanceof File && file.size) { if (file.size > MAX) return no("Choose a file under 4 MB.", 413); const bytes = new Uint8Array(await file.arrayBuffer()), mime = shipmentEvidenceMime(bytes); if (!mime) return no("Use a JPEG, a PNG or a PDF.", 400); path = `${session.companyId}/${unit.data}/${randomUUID()}`; const up = await bucket.upload(path, bytes, { contentType: mime, upsert: false }); if (up.error) return no("The file could not be stored. Try again.", 503); stored = { storage_path: path, mime_type: mime, sha256: createHash("sha256").update(bytes).digest("hex"), size_bytes: bytes.length }; }
    const saved = await (await createClient()).rpc("trade_command", { p_command: "record.save", p_payload: { unit_id: unit.data, ...fields, ...stored, request_id: key.data } as never }); if (saved.error) { if (path && /^(23|22|42501|P0)/.test(saved.error.code ?? "")) await bucket.remove([path]); return no(tradeError(saved.error).error, 409); } return NextResponse.json(saved.data, { status: 201 });
  } catch { return no("The upload is not confirmed. Reload the page before trying again.", 503); }
}
export async function GET(request: Request) {
  try { const id = uuid.safeParse(new URL(request.url).searchParams.get("id")); if (!id.success) return no("File not found.", 404); await getSessionContext(); const row = await tradeRead("record.file", { id: id.data }); if (!row.ok) return no("File not found.", 404); const file = await createAdminClient().storage.from(BUCKET).download(row.data.path); if (file.error) return no("File not available.", 503); return new NextResponse(file.data, { headers: { "Content-Type": row.data.mime, "Content-Disposition": `inline; filename="record.${row.data.mime === "application/pdf" ? "pdf" : row.data.mime === "image/png" ? "png" : "jpg"}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } }); } catch { return no("File not available.", 503); }
}
