import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { tradeDocumentPdf } from "@/lib/trade/pdf";
import { tradeLanguage, tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
/** One dealer record as a PDF. The database decides what this person may see of it, so hidden prices never reach the page. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = z.string().guid().safeParse((await params).id);
  if (!id.success) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await getSessionContext();
  const doc = await tradeRead("doc.get", { id: id.data });
  if (!doc.ok) return NextResponse.json({ error: doc.error }, { status: doc.code === "42501" ? 403 : 503 });
  const q = new URL(request.url).searchParams, picking = q.get("list") === "picking" && doc.data.doc_type === "order", asked = q.get("lang"), lang = asked === "hi" || asked === "en" ? asked : await tradeLanguage();
  const bytes = await tradeDocumentPdf(doc.data, nodeFontLoader, { picking, lang });
  return new NextResponse(Buffer.from(bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${doc.data.doc_no.replace(/[^A-Za-z0-9-]+/g, "-")}${picking ? "-picking" : ""}.pdf"`, "Cache-Control": "private, no-store" } });
}
