import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/auth";
import { logAuditEvent } from "@/lib/enterprise/audit";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { createClient } from "@/lib/supabase/server";
import { reader } from "@/lib/trade/bi/server";
import { can } from "@/lib/trade/model";
import { packPdf } from "@/lib/trade/pack-pdf";
import { findPack, packChoices, packQuery, runPack } from "@/lib/trade/packs";
import { tradeContext, tradeLanguage } from "@/lib/trade/server";

export const dynamic = "force-dynamic"; export const maxDuration = 60;
/** A combined report as PDF, with the figures of the screen. Every download is written to the audit log. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const pack = findPack((await params).id), no = (error: string, status: number) => NextResponse.json({ error }, { status }), q = new URL(request.url).searchParams; if (!pack) return no("Not found", 404);
  const session = await getSessionContext(), ctx = await tradeContext(); if (!ctx.ok || !ctx.data.unit) return no(ctx.ok ? "Choose the dealer" : ctx.error, 403);
  if (!can(ctx.data, ...pack.caps) || !can(ctx.data, "export")) return no("Your role cannot download this report.", 403);
  const c = packChoices(pack, Object.fromEntries(q), ctx.data.today), unit = ctx.data.unit; if (pack.when === "bundle" && !c.id) return no("Not found", 404); const r = await runPack(pack, c, reader(unit.id)); if (!r.ok) return no(r.error, 422);
  const audit = await logAuditEvent(await createClient(), { companyId: session.companyId, actorId: session.userId, action: "trade_report.exported", entityType: "trade_report", metadata: { report: pack.id, format: "pdf", choices: packQuery(pack, c).slice(0, 500) } }); if (audit.error) return no("The download could not be recorded, so it was not produced. Retry.", 503);
  const asked = q.get("lang"), lang = asked === "hi" || asked === "en" ? asked : await tradeLanguage(), e = ctx.data.entity as Record<string, string> | null, bytes = await packPdf(pack, r.blocks, c, { issuer: { name: e?.legal_name ?? unit.name, lines: [e?.address ?? "", e?.gstin ? `GSTIN ${e.gstin}` : ""].filter(Boolean) }, as_of: r.as_of, site: r.site, by: session.fullName ?? undefined }, nodeFontLoader, lang);
  return new NextResponse(Buffer.from(bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${unit.code.toLowerCase()}-${pack.id}-${c.to}.pdf"`, "Cache-Control": "private, no-store" } });
}
