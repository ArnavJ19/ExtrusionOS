import { createHash } from "node:crypto";
import { documentVerificationLink } from "@/lib/pdf/verification";
import { NextResponse } from "next/server";
import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { PdfDocumentWriter } from "@/lib/pdf/document-kit";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { custodyReaders, custodyRow, drawingReaders, drawingRelease } from "@/lib/quality/workstream";
import { buildDispatchQualityPdf, dispatchCertificateReaders, fetchDispatchQualityReport } from "@/lib/pdf/dispatch-quality";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatWeight } from "@/lib/utils/format";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = z.string().guid().safeParse((await params).id);
  const kind = z.enum(["certificate", "challan", "genealogy", "drawing"]).safeParse(new URL(request.url).searchParams.get("kind") ?? "genealogy");
  if (!id.success || !kind.success) return new NextResponse(null, { status: 400 });
  const context = await getSessionContext();
  const readers = kind.data === "challan" ? custodyReaders : kind.data === "drawing" ? drawingReaders
    : dispatchCertificateReaders;
  if (context.dealerId || !readers.includes(context.role)) {
    return new NextResponse(null, { status: 403 });
  }
  const db = await createClient();
  if (kind.data === "drawing") {
    const result = await db.rpc("get_quality_drawing_revision", { p_id: id.data });
    const parsed = drawingRelease.safeParse(result.data);
    if (!parsed.success) return new NextResponse(null, { status: result.error ? 503 : 404 });
    const drawing = parsed.data;
    if (drawing.storage_bucket !== "technical-drawings" || !drawing.storage_path?.startsWith(`${context.companyId}/`)) {
      return new NextResponse("This revision has no retained drawing PDF.", { status: 404 });
    }
    const stored = await db.storage.from(drawing.storage_bucket).download(drawing.storage_path);
    if (stored.error) return new NextResponse(null, { status: 404 });
    const bytes = Buffer.from(await stored.data.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== drawing.sha256 || !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      return new NextResponse("The retained file does not match this drawing revision.", { status: 409 });
    }
    if (drawing.state === "released") return pdf(bytes, `drawing-${id.data}.pdf`);
    const document = await PDFDocument.load(bytes);
    const font = await document.embedFont(StandardFonts.HelveticaBold);
    const stamp = drawing.state === "superseded" ? "SUPERSEDED" : "UNRELEASED";
    for (const page of document.getPages()) {
      const width = page.getWidth();
      const size = Math.min(width * 0.09, 52);
      page.drawText(stamp, { x: width * 0.17, y: page.getHeight() * 0.42, font, size,
        color: rgb(0.62, 0.14, 0.08), opacity: 0.38, rotate: degrees(24) });
    }
    return pdf(await document.save(), `drawing-${id.data}.pdf`);
  }
  const company = await db.from("companies").select("name, legal_name, gst_number, billing_address").eq("id", context.companyId).single();
  if (company.error) return new NextResponse(null, { status: 503 });
  const issuer = { name: company.data.legal_name || company.data.name, lines: [company.data.billing_address, company.data.gst_number] };
  if (kind.data === "challan") {
    const result = await db.rpc("get_finishing_vendor_custody", { p_id: id.data });
    const row = custodyRow.safeParse(result.data);
    if (!row.success) return new NextResponse(null, { status: result.error ? 503 : 404 });
    const data = row.data;
    const doc = await PdfDocumentWriter.create({ title: "JOB-WORK DELIVERY CHALLAN", issuer, number: data.document_number,
      meta: [["Issued", formatDate(data.sent_on)], ["Job worker", data.vendor_name]] }, nodeFontLoader, data);
    doc.fields([["Process", data.finishing_type.replaceAll("_", " ")],
      ["Shade", [data.color_code, data.shade_name].filter(Boolean).join(" / ")], ["Material sent", formatWeight(data.sent_kg)],
      ["Returned good", formatWeight(data.good_kg)], ["Returned rejected", formatWeight(data.rejected_kg)],
      ["Outstanding", formatWeight(data.outstanding_kg)], ["Return due", data.due_on ? formatDate(data.due_on) : "Return window pending"]], { columns: 2 });
    doc.verifyPrintedReference(documentVerificationLink(["job-work-challan", context.companyId, id.data, 1]));
    return pdf(await doc.finish(), `job-work-${id.data}.pdf`);
  }
  const { report, error } = await fetchDispatchQualityReport(db,id.data);
  if (error) return new NextResponse(null, { status: error.code === "42501" ? 403 : 503 });
  if (!report.success) return new NextResponse(null, { status: 404 });
  const bytes = await buildDispatchQualityPdf(report.data,issuer,kind.data === "certificate",
    kind.data === "certificate" ? documentVerificationLink(["test-certificate", context.companyId, id.data, 1]) : null);
  if (!bytes) {
    return new NextResponse("A certificate requires cleared recall holds, linked passing chemistry and approved inspection readings against a registered specification for every bundle.",
      { status: 409, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" } });
  }
  return pdf(bytes, `quality-${kind.data}-${id.data}.pdf`);
}

function pdf(bytes: Uint8Array, filename: string) {
  return new NextResponse(Buffer.from(bytes), { headers: {
    "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${filename}"`, "Cache-Control": "private, no-store",
  } });
}
