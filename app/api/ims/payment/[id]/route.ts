import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { paymentPdf } from "@/lib/trade/money-pdf";
import { tradeLanguage, tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
/** The receipt of one payment, or the voucher of one refund. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = z.string().guid().safeParse((await params).id); if (!id.success) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await getSessionContext(); const asked = new URL(request.url).searchParams.get("lang"), lang = asked === "hi" || asked === "en" ? asked : await tradeLanguage(), r = await tradeRead("payment.paper", { id: id.data });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.code === "42501" ? 403 : 422 });
  return new NextResponse(Buffer.from(await paymentPdf(r.data, nodeFontLoader, { lang })), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${r.data.number}.pdf"`, "Cache-Control": "private, no-store" } });
}
