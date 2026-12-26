import { documentVerificationLink } from "@/lib/pdf/verification";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { PdfDocumentWriter } from "@/lib/pdf/document-kit";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { createClient } from "@/lib/supabase/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = z.string().guid().safeParse((await params).id);
  if (!id.success) return new NextResponse(null, { status: 404 });
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin"].includes(context.role)) return new NextResponse(null, { status: 403 });
  const supabase = await createClient();
  const [pass, company] = await Promise.all([
    supabase.rpc("counter_sale_command", { p_command: "gate_pass", p_payload: { dispatch_id: id.data } }),
    supabase.from("companies").select("name, legal_name").eq("id", context.companyId).single()
  ]);
  if (pass.error || company.error) return new NextResponse(null, { status: 503 });
  if (!pass.data || !company.data) return new NextResponse(null, { status: 404 });
  const row = pass.data;
  const name = company.data.legal_name || company.data.name;
  const exitedAt = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(row.exited_at));
  const gate = await PdfDocumentWriter.create({ title: "COUNTER SALE GATE PASS", number: row.dispatch_number, issuer: { name, lines: [] },
    meta: [["Gate exit", exitedAt], ["Order", row.order_number], ["Invoice", row.invoice_number]] }, nodeFontLoader, row);
  gate.fields([["Customer", row.customer], ["Vehicle", row.vehicle_number], ["E-way bill", row.eway_bill_number],
    ["Bundle", row.bundle], ["Profile", row.profile], ["Pieces", String(row.pieces)], ["Net weight", `${row.kg} kg`],
    ["Gate record", row.id]], { columns: 2 });
  gate.verifyPrintedReference(documentVerificationLink(["gate-pass", context.companyId, id.data, 1]));
  return new NextResponse(Buffer.from(await gate.finish()), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="gate-pass-${id.data}.pdf"`, "Cache-Control": "private, no-store" }
  });
}
