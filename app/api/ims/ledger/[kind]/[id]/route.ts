import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { logAuditEvent } from "@/lib/enterprise/audit";
import { XLSX_MIME } from "@/lib/exports/xlsx";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { createClient } from "@/lib/supabase/server";
import { ledgerPdf, ledgerWorkbook } from "@/lib/trade/money-pdf";
import { tradeLanguage, tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** The ledger of one customer or supplier for a period, as PDF or Excel. The database decides who may read it; each file is logged. */
export async function GET(request: Request, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params, q = new URL(request.url).searchParams, format = q.get("format") ?? "pdf", key = z.string().guid().safeParse(id);
  if ((kind !== "customer" && kind !== "supplier") || !key.success || !["pdf", "xlsx"].includes(format)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const session = await getSessionContext(), from = date.safeParse(q.get("from")), to = date.safeParse(q.get("to")), asked = q.get("lang"), lang = asked === "hi" || asked === "en" ? asked : await tradeLanguage();
  const r = await tradeRead(kind === "customer" ? "customer.statement" : "supplier.ledger", { id: key.data, ...(from.success ? { from: from.data } : {}), ...(to.success ? { to: to.data } : {}) });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.code === "42501" ? 403 : 422 });
  const audit = await logAuditEvent(await createClient(), { companyId: session.companyId, actorId: session.userId, action: "trade_ledger.exported", entityType: "trade_ledger", metadata: { kind, id: key.data, format, from: r.data.from, to: r.data.to, entries: r.data.entries.length } });
  if (audit.error) return NextResponse.json({ error: "The download could not be recorded, so it was not produced. Retry." }, { status: 503 });
  const name = `${kind}-ledger-${String(r.data.party.name).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 40) || "party"}-${r.data.to}`;
  if (format === "xlsx") return new NextResponse(Buffer.from(ledgerWorkbook(kind, r.data, lang)), { headers: { "Content-Type": XLSX_MIME, "Content-Disposition": `attachment; filename="${name}.xlsx"`, "Cache-Control": "private, no-store" } });
  return new NextResponse(Buffer.from(await ledgerPdf(kind, r.data, nodeFontLoader, { lang })), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}.pdf"`, "Cache-Control": "private, no-store" } });
}
