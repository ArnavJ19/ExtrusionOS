import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { escapeCsvCell } from "@/lib/utils/csv";

const columns = {
  documents: ["document_type","document_number","document_date","original_invoice","customer_gstin","place_of_supply","taxable","cgst","sgst","utgst","igst","tax","total"],
  hsn: ["supply","hsn","tax_rate","unit","quantity","taxable","tax"],
};

export async function GET(request: Request) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner","admin","accounts"].includes(context.role)) return NextResponse.json({ error:"Permission denied." },{ status:403 });
    const query = new URL(request.url).searchParams;
    const input = z.object({ from:z.string().date(),to:z.string().date(),view:z.enum(["documents","hsn"]) })
      .safeParse({ from:query.get("from"),to:query.get("to"),view:query.get("view") });
    if (!input.success) return NextResponse.json({ error:"Choose a valid GST reporting period." },{ status:400 });
    const { from,to,view } = input.data;
    const db = await createClient();
    const result = await db.rpc("fs_outward_gst_register",{ p_from:from,p_to:to,p_view:view });
    if (result.error) {
      const message = result.error.message;
      return NextResponse.json({ error:message.startsWith("AP: ") ? message.slice(4) : "The GST register is unavailable." },
        { status:message.startsWith("AP: ") ? 400 : 503 });
    }
    const rows = (result.data ?? []) as Record<string,unknown>[];
    const csv = [columns[view].join(","), ...rows.map(row => columns[view].map(column => {
      const value = row[column];
      return typeof value === "number" && Number.isFinite(value) ? String(value) : escapeCsvCell(value);
    }).join(","))].join("\n");
    return new Response(csv,{ headers:{
      "content-type":"text/csv; charset=utf-8","cache-control":"private, no-store",
      "content-disposition":`attachment; filename="gst-${view}-${from}-${to}.csv"`,
    } });
  } catch {
    return NextResponse.json({ error:"The GST register is unavailable." },{ status:503 });
  }
}
