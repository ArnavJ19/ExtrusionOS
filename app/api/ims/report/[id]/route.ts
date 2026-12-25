import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/auth";
import { logAuditEvent } from "@/lib/enterprise/audit";
import { XLSX_MIME } from "@/lib/exports/xlsx";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { createClient } from "@/lib/supabase/server";
import { can } from "@/lib/trade/model";
import { tradeReportPdf } from "@/lib/trade/pdf";
import { reportCsv, reportParams, reportWorkbook } from "@/lib/trade/report-export";
import { findReport } from "@/lib/trade/reports";
import type { TradeContext } from "@/lib/trade/model";
import { tradeContext, tradeLanguage, tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
/** A report as PDF, Excel or CSV, from the same read as the screen. Every download is written to the audit log. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const report = findReport((await params).id), url = new URL(request.url), format = url.searchParams.get("format") ?? "pdf";
  if (!report || report.mode !== "data" || !["pdf", "xlsx", "csv"].includes(format)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const session = await getSessionContext(), unit = new URL(request.url).searchParams.get("unit"), ctx = unit ? await tradeRead<TradeContext>("context", { unit_id: unit }) : await tradeContext();
  if (!ctx.ok || !ctx.data.unit || !can(ctx.data, ...report.caps) || !can(ctx.data, "export")) return NextResponse.json({ error: "Your role cannot download this report." }, { status: 403 });
  const values = reportParams(report, Object.fromEntries(url.searchParams), ctx.data.today), result = await tradeRead("report", { unit_id: ctx.data.unit.id, key: report.key, ...values });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 422 });
  const audit = await logAuditEvent(await createClient(), { companyId: session.companyId, actorId: session.userId, action: "trade_report.exported", entityType: "trade_report", metadata: { report: report.id, format, rows: result.data.rows.length, filters: values } });
  if (audit.error) return NextResponse.json({ error: "The download could not be recorded, so it was not produced. Retry." }, { status: 503 });
  // A file is in the language of the screen it was asked for on, unless the link names one.
  const asked = url.searchParams.get("lang"), lang = asked === "hi" || asked === "en" ? asked : await tradeLanguage();
  const name = `${ctx.data.unit.code.toLowerCase()}-${report.id}-${ctx.data.today}`, headers = (type: string, ext: string, inline = false) => ({ "Content-Type": type, "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${name}.${ext}"`, "Cache-Control": "private, no-store" });
  if (format === "csv") return new NextResponse(reportCsv(report, result.data, lang), { headers: headers("text/csv; charset=utf-8", "csv") });
  if (format === "xlsx") return new NextResponse(Buffer.from(reportWorkbook(report, result.data, lang)), { headers: headers(XLSX_MIME, "xlsx") });
  const e = ctx.data.entity as Record<string, string> | null;
  const bytes = await tradeReportPdf(report, result.data, { name: e?.legal_name ?? ctx.data.unit.name, lines: [e?.gstin ? `GSTIN ${e.gstin}` : "", ctx.data.unit.name].filter(Boolean) }, [], nodeFontLoader, lang);
  return new NextResponse(Buffer.from(bytes), { headers: headers("application/pdf", "pdf", true) });
}
