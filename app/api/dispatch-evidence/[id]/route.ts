import { NextResponse } from "next/server";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getSessionContext } from "@/lib/auth";
import { DISPATCH_FLOOR_ROLES } from "@/lib/dispatch-autopilot/commands";
import { SHIPMENT_EVIDENCE_BUCKET, SHIPMENT_EVIDENCE_MAX_BYTES, shipmentEvidenceKind, shipmentEvidenceMime } from "@/lib/dispatches/shipment-evidence";

const uuid = z.string().uuid();

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || ![...DISPATCH_FLOOR_ROLES,"accounts","quality"].some(role => role === context.role)) {
      return NextResponse.json({ error: "Permission denied." }, { status: 403 });
    }
    const dispatchId = uuid.safeParse((await params).id);
    if (!dispatchId.success) return NextResponse.json({ error: "Invalid dispatch." }, { status: 400 });
    if (Number(request.headers.get("content-length")) > SHIPMENT_EVIDENCE_MAX_BYTES + 8192) {
      return NextResponse.json({ error: "Choose a file under 4 MB." }, { status: 413 });
    }
    const client = await createClient();
    const dispatch = await client.from("dispatches").select("id,delivery_status").eq("company_id",context.companyId).eq("id",dispatchId.data).maybeSingle();
    if (dispatch.error || !dispatch.data) return NextResponse.json({ error: "Dispatch not available." }, { status: 404 });
    const data = await request.formData();
    const kind = shipmentEvidenceKind.safeParse(data.get("kind"));
    const file = data.get("file");
    if (!kind.success || !(file instanceof File) || !file.size || file.size > SHIPMENT_EVIDENCE_MAX_BYTES) {
      return NextResponse.json({ error: "Choose a shipment file under 4 MB." }, { status: 400 });
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = shipmentEvidenceMime(bytes);
    if (!mime || (kind.data === "load_photo" ? mime === "application/pdf" : mime !== "application/pdf")) {
      return NextResponse.json({ error: "Use a JPEG or PNG for the loaded vehicle, or a PDF for shipment documents." }, { status: 400 });
    }
    if (mime === "application/pdf") {
      const readable = await PDFDocument.load(bytes).then(document => document.getPageCount() > 0).catch(() => false);
      if (!readable) return NextResponse.json({ error: "Choose a readable, unlocked PDF with at least one page." }, { status: 400 });
    }
    const path = `${context.companyId}/${dispatchId.data}/${crypto.randomUUID()}`;
    const admin = createAdminClient();
    const bucket = admin.storage.from(SHIPMENT_EVIDENCE_BUCKET);
    const upload = await bucket.upload(path, bytes, { contentType: mime, upsert: false });
    if (upload.error) return NextResponse.json({ error: "The shipment file could not be uploaded." }, { status: 503 });
    const record = await admin.rpc("fs_record_shipment_evidence", {
      p_company: context.companyId, p_actor: context.userId,
      p_dispatch: dispatchId.data, p_kind: kind.data, p_path: path, p_mime: mime,
    });
    if (record.error) {
      // Check the record before removing an upload after an uncertain response.
      const check = await client.from("shipment_evidence").select("id").eq("company_id",context.companyId).eq("storage_path",path).maybeSingle();
      if (check.data) return NextResponse.json({ id: check.data.id }, { status: 201 });
      if (!check.error && /^(23|P0001|42501)/.test(record.error.code ?? "")) await bucket.remove([path]);
      return NextResponse.json({ error: record.error.message.startsWith("AP: ") ? record.error.message.slice(4) : "The file could not be linked to this dispatch." }, { status: 409 });
    }
    return NextResponse.json({ id: record.data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "The shipment file could not be confirmed. Reload the evidence list." }, { status: 503 });
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const context = await getSessionContext();
    const dispatch = uuid.safeParse((await params).id);
    const evidence = uuid.safeParse(new URL(request.url).searchParams.get("file"));
    if (context.dealerId || !dispatch.success || !evidence.success) return NextResponse.json({ error: "File not found." }, { status: 404 });
    const client = await createClient();
    const result = await client.from("shipment_evidence").select("storage_path,mime_type").eq("company_id",context.companyId)
      .eq("dispatch_id",dispatch.data).eq("id",evidence.data).maybeSingle();
    if (result.error || !result.data) return NextResponse.json({ error: "File not found." }, { status: 404 });
    const file = await createAdminClient().storage.from(SHIPMENT_EVIDENCE_BUCKET).download(result.data.storage_path);
    if (file.error) return NextResponse.json({ error: "File not available." }, { status: 503 });
    const extension = result.data.mime_type === "application/pdf" ? "pdf" : result.data.mime_type === "image/png" ? "png" : "jpg";
    return new NextResponse(file.data, { headers: { "Content-Type": result.data.mime_type, "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="shipment-${evidence.data}.${extension}"` } });
  } catch {
    return NextResponse.json({ error: "File not available." }, { status: 503 });
  }
}
