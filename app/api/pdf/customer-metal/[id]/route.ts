import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { customerMetalMonth, stockQuantity, stockReaders } from "@/lib/inventory/warehouse";
import { PdfDocumentWriter } from "@/lib/pdf/document-kit";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { createClient } from "@/lib/supabase/server";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const customer = z.string().guid().safeParse((await params).id);
  const month = new URL(request.url).searchParams.get("month") ?? getBusinessDateBoundaries().today.slice(0, 7);
  if (!customer.success || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return new NextResponse(null, { status: 400 });
  const context = await getSessionContext();
  if (context.dealerId || ![...stockReaders, "quality"].includes(context.role)) return new NextResponse(null, { status: 403 });
  const db = await createClient();
  const [statement, company] = await Promise.all([
    db.rpc("get_customer_metal_month", { p_customer: customer.data, p_month: `${month}-01` }),
    db.from("companies").select("name, legal_name").eq("id", context.companyId).single(),
  ]);
  if (statement.error || company.error || !company.data) return new NextResponse(null, { status: 503 });
  const parsed = customerMetalMonth.safeParse(statement.data);
  if (!parsed.success) return new NextResponse(null, { status: 404 });
  const data = parsed.data;
  const pdf = await PdfDocumentWriter.create({ title: "CUSTOMER METAL STATEMENT", number: month,
    issuer: { name: company.data.legal_name || company.data.name, lines: [] }, meta: [["Customer", data.customer], ["Statement period", month]],
  }, nodeFontLoader, data);
  pdf.fields([
    ["Opening held", stockQuantity(data.opening_kg)], ["Received", stockQuantity(data.received_kg)], ["Issued to job-work", stockQuantity(data.issued_kg)],
    ["Profiles returned", stockQuantity(data.profile_returned_kg)], ["Scrap returned", stockQuantity(data.scrap_returned_kg)],
    ["Raw metal returned", stockQuantity(data.raw_returned_kg)], ["Agreed process loss", stockQuantity(data.agreed_loss_kg)],
    ["Net reversals", stockQuantity(data.net_reversals_kg)], ["Closing held", stockQuantity(data.closing_kg)],
    ["Raw metal held", stockQuantity(data.custody.customer_raw ?? 0)], ["In process", stockQuantity(data.custody.customer_wip ?? 0)],
    ["Finished profiles held", stockQuantity(data.custody.customer_output ?? 0)], ["Scrap held", stockQuantity(data.custody.customer_scrap ?? 0)],
  ], { columns: 2 });
  return new NextResponse(Buffer.from(await pdf.finish()), { headers: {
    "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="customer-metal-${month}.pdf"`, "Cache-Control": "private, no-store",
  } });
}
