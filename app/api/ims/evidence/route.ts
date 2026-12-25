import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { shipmentEvidenceMime } from "@/lib/dispatches/shipment-evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { tradeError } from "@/lib/trade/errors";
import { tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
const BUCKET = "trade-evidence", MAX = 4 * 1024 * 1024, uuid = z.string().guid(), no = (error: string, status: number) => NextResponse.json({ error }, { status });

/** Stores a photo or PDF for one document, bundle or problem report. The database decides, as the signed-in person, whether they may see that record. */
export async function POST(request: Request) {
  try {
    const session = await getSessionContext();
    if (Number(request.headers.get("content-length")) > MAX + 8192) return no("Choose a file under 4 MB.", 413);
    const form = await request.formData(), kind = form.get("kind"), id = uuid.safeParse(form.get("id")), key = uuid.safeParse(form.get("request_id")), file = form.get("file"), caption = String(form.get("caption") ?? "").trim().slice(0, 200);
    if ((kind !== "doc" && kind !== "lot" && kind !== "problem") || !id.success || !key.success || !(file instanceof File) || !file.size || file.size > MAX) return no("Choose a JPEG, PNG or PDF under 4 MB.", 400);
    const allowed = await tradeRead(`${kind}.get`, { id: id.data }); if (!allowed.ok) return no(allowed.error, 403);
    const bytes = new Uint8Array(await file.arrayBuffer()), mime = shipmentEvidenceMime(bytes); if (!mime) return no("Use a JPEG, a PNG or a PDF.", 400);
    const path = `${session.companyId}/${id.data}/${randomUUID()}`, bucket = createAdminClient().storage.from(BUCKET), up = await bucket.upload(path, bytes, { contentType: mime, upsert: false });
    if (up.error) return no("The file could not be stored. Try again.", 503);
    const saved = await (await createClient()).rpc("trade_command", { p_command: "evidence.add", p_payload: { unit_id: kind === "doc" ? allowed.data.unit.id : allowed.data.unit_id, [`${kind}_id`]: id.data, storage_path: path, mime_type: mime, sha256: createHash("sha256").update(bytes).digest("hex"), size_bytes: bytes.length, ...(caption.length > 1 ? { caption } : {}), request_id: key.data } as never });
    if (saved.error) { if (/^(23|22|42501|P0)/.test(saved.error.code ?? "")) await bucket.remove([path]); return no(tradeError(saved.error).error, 409); }
    return NextResponse.json(saved.data, { status: 201 });
  } catch { return no("The upload is not confirmed. Reload the page before trying again.", 503); }
}
export async function GET(request: Request) {
  try {
    const id = uuid.safeParse(new URL(request.url).searchParams.get("id")), session = await getSessionContext(); if (!session.companyId || !id.success) return no("File not found.", 404);
    const row = await tradeRead("evidence.file", { id: id.data }); if (!row.ok) return no("File not found.", 404);
    const file = await createAdminClient().storage.from(BUCKET).download(row.data.path); if (file.error) return no("File not available.", 503);
    return new NextResponse(file.data, { headers: { "Content-Type": row.data.mime, "Content-Disposition": `inline; filename="evidence.${row.data.mime === "application/pdf" ? "pdf" : row.data.mime === "image/png" ? "png" : "jpg"}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch { return no("File not available.", 503); }
}
