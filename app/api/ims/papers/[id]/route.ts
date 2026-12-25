import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { paperPdf, type Paper } from "@/lib/trade/bi/paper-pdf";
import { tradeLanguage, tradeRead } from "@/lib/trade/server";
export const dynamic = "force-dynamic";
/** The PDF of one issued paper, drawn from its fixed copy. A copy that was altered in storage is not printed. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = z.string().guid().safeParse((await params).id); if (!id.success) return NextResponse.json({ error: "Not found" }, { status: 404 }); await getSessionContext(); const r = await tradeRead<Paper & { intact: boolean }>("paper.get", { id: id.data }); if (!r.ok) return NextResponse.json({ error: r.error }, { status: 404 }); if (!r.data.intact) return NextResponse.json({ error: "The stored copy of this paper does not match its seal. Tell the system's support." }, { status: 409 });
  const q = new URL(request.url).searchParams, asked = q.get("lang"), lang = asked === "hi" || asked === "en" ? asked : await tradeLanguage(), bytes = await paperPdf(r.data, nodeFontLoader, { lang }); return new NextResponse(Buffer.from(bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `${q.get("download") ? "attachment" : "inline"}; filename="${r.data.paper_no.replace(/[^A-Za-z0-9-]/g, "-")}${r.data.revision > 1 ? `-r${r.data.revision}` : ""}.pdf"`, "Cache-Control": "private, no-store" } });
}
