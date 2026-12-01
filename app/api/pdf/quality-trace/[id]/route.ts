import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { PdfDocumentWriter } from "@/lib/pdf/document-kit";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { certificateReady, custodyReaders, custodyRow, dispatchReport, drawingReaders, drawingRelease } from "@/lib/quality/workstream";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatWeight } from "@/lib/utils/format";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = z.string().uuid().safeParse((await params).id);
  const kind = z.enum(["certificate", "challan", "genealogy", "drawing"]).safeParse(new URL(request.url).searchParams.get("kind") ?? "genealogy");
  if (!id.success || !kind.success) return new NextResponse(null, { status: 400 });
  const context = await getSessionContext();
  const readers = kind.data === "challan" ? custodyReaders : kind.data === "drawing" ? drawingReaders
    : ["owner", "admin", "quality", "factory_manager", "dispatch_manager", "accounts"];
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
    return pdf(await doc.finish(), `job-work-${id.data}.pdf`);
  }
  const result = await db.rpc("get_quality_dispatch_report", { p_dispatch: id.data });
  if (result.error) return new NextResponse(null, { status: result.error.code === "42501" ? 403 : 503 });
  const report = dispatchReport.safeParse(result.data);
  if (!report.success) return new NextResponse(null, { status: 404 });
  const data = report.data;
  const traced = data.bundles.filter(row => row.evidence.complete).length;
  if (kind.data === "certificate" && !certificateReady(data)) {
    return new NextResponse("A certificate requires cleared recall holds, linked passing chemistry and approved inspection readings against a registered specification for every bundle.",
      { status: 409, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" } });
  }
  const doc = await PdfDocumentWriter.create({
    title: kind.data === "certificate" ? "MILL TEST CERTIFICATE" : "PRODUCT GENEALOGY REPORT", issuer, number: data.dispatch,
    meta: [["Customer", data.customer], ["Dispatch date", formatDate(data.date)]],
    stamp: data.bundles.some(row => row.held) ? { text: "RECALL HOLD", tone: "warning" }
      : traced < data.bundles.length || !traced ? { text: "TRACE INCOMPLETE", tone: "warning" } : undefined,
  }, nodeFontLoader, data);
  doc.paragraph(`${traced} of ${data.bundles.length} packed bundles have a keyed path to heat chemistry.`);
  const columns = [
    { header: "Observation", width: 162 }, { header: "Recorded value", width: 218 },
    { header: "Result", width: 135 },
  ];
  for (const bundle of data.bundles) {
    doc.paragraph(`${bundle.bundle}  |  ${bundle.profile || "Profile unavailable"}  |  ${formatWeight(bundle.weight_kg)}`, { bold: true });
    const readings: string[][] = [];
    for (const heat of bundle.evidence.heats) {
      readings.push([`Heat ${heat.heat_number}`, [heat.alloy, heat.temper, formatDate(heat.tested_at)].filter(Boolean).join(" / "), heat.result || "Chemistry pending"]);
      for (const [element, value] of Object.entries(heat.composition ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
        if (value != null) readings.push([element, `${value}%`, "Composition"]);
      }
    }
    for (const qc of bundle.evidence.qc) {
      readings.push(["Approved inspection", [formatDate(qc.inspected_at), qc.standard_reference, qc.revision, qc.specification_temper, qc.surface_class].filter(Boolean).join(" / "), "Pass"]);
      if (typeof qc.readings.hardness_webster === "number") readings.push(["Webster hardness", String(qc.readings.hardness_webster), "HW"]);
      if (typeof qc.readings.weight_kg_per_m === "number") readings.push(["Weight per metre", String(qc.readings.weight_kg_per_m), "kg/m"]);
      for (const item of qc.characteristics) {
        const limits = [item.lower_limit, item.upper_limit].filter(value => value != null).join(" to ");
        const observed = item.observed == null ? item.visual_ok ? "Visual pass" : "Pending" : `${item.observed} ${item.unit ?? ""}`.trim();
        readings.push([item.characteristic, observed, [item.outcome, limits].filter(Boolean).join(" / ")]);
      }
    }
    doc.table(columns, readings, { emptyText: "No verified quality or heat readings are linked to this bundle." });
  }
  return pdf(await doc.finish(), `quality-${kind.data}-${id.data}.pdf`);
}

function pdf(bytes: Uint8Array, filename: string) {
  return new NextResponse(Buffer.from(bytes), { headers: {
    "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${filename}"`, "Cache-Control": "private, no-store",
  } });
}
