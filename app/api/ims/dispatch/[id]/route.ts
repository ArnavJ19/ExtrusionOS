import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { loadChallanPdf } from "@/lib/pdf/loaders";
import { createAdminClient } from "@/lib/supabase/admin";
import { tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
const no = (error: string, status: number) => NextResponse.json({ error }, { status });

/** The challan or packing list (no prices) of one Omalco dispatch. The dealer's own read decides first; only then is the paper built. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSessionContext(), id = z.string().guid().safeParse((await params).id); if (!session.companyId || !id.success) return no("Dispatch not found.", 404);
    const mine = await tradeRead("omalco.dispatch", { id: id.data }); if (!mine.ok || mine.data.id !== id.data) return no("Dispatch not found.", 404);
    if (mine.data.stage === "preparing") return no("This dispatch has not left Omalco yet.", 409);
    const pdf = await loadChallanPdf(createAdminClient() as never, session, id.data, new URL(request.url).searchParams.get("document") === "packing-list");
    if (!pdf.ok) return no(pdf.error, pdf.status);
    return new NextResponse(Buffer.from(pdf.bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${pdf.filename}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch { return no("The document could not be made. Try again.", 503); }
}
