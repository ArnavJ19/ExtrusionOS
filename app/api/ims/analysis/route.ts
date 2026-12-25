import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/auth";
import { logAuditEvent } from "@/lib/enterprise/audit";
import { XLSX_MIME } from "@/lib/exports/xlsx";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { createClient } from "@/lib/supabase/server";
import { readChoices, writeChoices } from "@/lib/trade/bi/address";
import { customReport, decodeDefinition } from "@/lib/trade/bi/custom";
import { biCsv, biPdf, biWorkbook } from "@/lib/trade/bi/files";
import { findBi } from "@/lib/trade/bi/registry";
import { runReport } from "@/lib/trade/bi/run";
import { biLimits, reader } from "@/lib/trade/bi/server";
import { can, type TradeContext } from "@/lib/trade/model";
import { tradeContext, tradeLanguage, tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic"; export const maxDuration = 60;
/** A numbered or own report as a file: the same question and choices as the screen, with every row. Each download is written to the audit log. */
export async function GET(request: Request) {
  const url = new URL(request.url), q = url.searchParams, format = q.get("format") ?? "pdf", d = q.get("d"), own = d ? decodeDefinition(d) : null, report = own ? customReport(own) : findBi(q.get("report") ?? ""), no = (error: string, status: number) => NextResponse.json({ error }, { status });
  if (!report || report.mode === "reuse" || !["pdf", "xlsx", "csv"].includes(format)) return no("Not found", 404); const session = await getSessionContext(), unit = q.get("unit") ?? undefined, ctx = unit ? await tradeRead<TradeContext>("context", { unit_id: unit }) : await tradeContext(); if (!ctx.ok || !ctx.data.unit || !can(ctx.data, "export")) return no("Your role cannot download this report.", 403);
  const address: Record<string, string | string[]> = {}; for (const k of new Set(q.keys())) { const v = q.getAll(k); address[k] = v.length > 1 ? v : v[0]; } const c = readChoices(address, report.period, ctx.data.today), o = await runReport(report, c, ctx.data.today, await biLimits(ctx.data.unit.id), reader(ctx.data.unit.id), true); if (o.error) return no(o.error, 422);
  const audit = await logAuditEvent(await createClient(), { companyId: session.companyId, actorId: session.userId, action: "trade_report.exported", entityType: "trade_report", metadata: { report: report.id, format, rows: o.rows.length, choices: writeChoices(c).toString().slice(0, 500) } }); if (audit.error) return no("The download could not be recorded, so it was not produced. Retry.", 503);
  const asked = q.get("lang"), lang = asked === "hi" || asked === "en" ? asked : await tradeLanguage(), name = `${ctx.data.unit.code.toLowerCase()}-${report.id}-${ctx.data.today}`, headers = (type: string, ext: string, inline = false) => ({ "Content-Type": type, "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${name}.${ext}"`, "Cache-Control": "private, no-store" });
  if (format === "csv") return new NextResponse(biCsv(report, o, lang), { headers: headers("text/csv; charset=utf-8", "csv") }); if (format === "xlsx") return new NextResponse(Buffer.from(biWorkbook(report, o, c, lang)), { headers: headers(XLSX_MIME, "xlsx") });
  const e = ctx.data.entity as Record<string, string> | null; return new NextResponse(Buffer.from(await biPdf(report, o, c, { name: e?.legal_name ?? ctx.data.unit.name, lines: [e?.address ?? "", e?.gstin ? `GSTIN ${e.gstin}` : ""].filter(Boolean) }, nodeFontLoader, lang)), { headers: headers("application/pdf", "pdf", true) });
}
