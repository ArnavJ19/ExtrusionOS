import { documentVerificationLink } from "@/lib/pdf/verification";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { loadChallanPdf, loadInvoicePdf } from "@/lib/pdf/loaders";
import { mergePdfs } from "@/lib/pdf/merge";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { SHIPMENT_EVIDENCE_BUCKET } from "@/lib/dispatches/shipment-evidence";
import { buildDispatchQualityPdf, dispatchCertificateReaders, fetchDispatchQualityReport } from "@/lib/pdf/dispatch-quality";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "dispatches")) return NextResponse.json({ error: "Permission denied." }, { status: 403 });
  const id = z.string().guid().safeParse((await params).id);
  if (!id.success) return NextResponse.json({ error: "Invalid dispatch." }, { status: 400 });
  const packingOnly = new URL(request.url).searchParams.get("document") === "packing-list";
  try {
    const db = await createClient();
    const packing = await loadChallanPdf(db, context, id.data, true);
    if (!packing.ok) return NextResponse.json({ error: packing.error }, { status: packing.status });
    let bytes = packing.bytes;
    if (!packingOnly) {
      const challan = await loadChallanPdf(db, context, id.data);
      if (!challan.ok) return NextResponse.json({ error: challan.error }, { status: challan.status });
      const parts = [challan.bytes, packing.bytes];
      if (can(context.role, "read", "financials")) {
        const invoices = await db.from("invoices").select("id").eq("company_id", context.companyId).eq("dispatch_id", id.data)
          .is("deleted_at",null).not("issued_at","is",null)
          .in("status", ["generated", "sent", "partially_paid", "paid", "overdue"]).order("invoice_number");
        if (invoices.error) return NextResponse.json({ error: "Could not read shipment invoices." }, { status: 503 });
        for (const invoice of invoices.data ?? []) {
          const document = await loadInvoicePdf(db, context, invoice.id);
          if (!document.ok) return NextResponse.json({ error: document.error }, { status: document.status });
          parts.push(document.bytes);
        }
      }
      if (dispatchCertificateReaders.includes(context.role)) {
        const [{report,error},company] = await Promise.all([
          fetchDispatchQualityReport(db,id.data),
          db.from("companies").select("name,legal_name,billing_address,gst_number").eq("id",context.companyId).maybeSingle(),
        ]);
        if (error || company.error) return NextResponse.json({ error: "Could not check the shipment certificate." }, { status: 503 });
        if (report.success && company.data) {
          const certificate = await buildDispatchQualityPdf(report.data,{ name:company.data.legal_name || company.data.name,
            lines:[company.data.billing_address,company.data.gst_number] },true,
            documentVerificationLink(["test-certificate", context.companyId, id.data, 1]));
          if (certificate) parts.push(certificate);
        }
      }
      const evidence = await db.from("shipment_evidence").select("storage_path").eq("company_id", context.companyId)
        .eq("dispatch_id", id.data).eq("mime_type", "application/pdf").order("kind").order("uploaded_at");
      if (evidence.error) return NextResponse.json({ error: "Could not read the attached shipment documents." }, { status: 503 });
      if (evidence.data?.length) {
        const bucket = createAdminClient().storage.from(SHIPMENT_EVIDENCE_BUCKET);
        for (const document of evidence.data) {
          const file = await bucket.download(document.storage_path);
          if (file.error) return NextResponse.json({ error: "A shipment attachment could not be read." }, { status: 503 });
          parts.push(new Uint8Array(await file.data.arrayBuffer()));
        }
      }
      bytes = await mergePdfs(parts, `Shipment documents ${packing.label}`);
    }
    return new NextResponse(Buffer.from(bytes), { headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${packingOnly ? "packing-list" : "shipment"}-${id.data}.pdf"`,
      "Cache-Control": "private, no-store",
    } });
  } catch {
    return NextResponse.json({ error: "Shipment documents could not be prepared." }, { status: 503 });
  }
}
