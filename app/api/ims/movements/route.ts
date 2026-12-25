import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/auth";
import { logAuditEvent } from "@/lib/enterprise/audit";
import { nodeFontLoader } from "@/lib/pdf/font-loader-node";
import { createClient } from "@/lib/supabase/server";
import { LEDGER_TYPES, ledgerPeriod } from "@/lib/trade/movement-ledger";
import { movementLedgerPdf } from "@/lib/trade/movement-pdf";
import { tradeContext, tradeLanguage, tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The movement ledger as PDF: ?period=today|yesterday|this_week|last_week|last_7|this_month|last_month|last_30|this_fy|custom &from &to &type &site. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams, session = await getSessionContext(), ctx = await tradeContext(); if (!ctx.ok || !ctx.data.unit) return NextResponse.json({ error: ctx.ok ? "Choose the dealer" : ctx.error }, { status: 403 });
  const period = ledgerPeriod({ period: q.get("period"), from: q.get("from"), to: q.get("to") }, ctx.data.today); if ("error" in period) return NextResponse.json({ error: period.error }, { status: 400 });
  const type = q.get("type"), site = q.get("site"), asked = q.get("lang"), lang = asked === "hi" || asked === "en" ? asked : await tradeLanguage(), r = await tradeRead("movement.ledger", { from: period.from, to: period.to, ...(type && Object.hasOwn(LEDGER_TYPES, type) ? { type } : {}), ...(site && UUID.test(site) ? { site_id: site } : {}) });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.code === "42501" ? 403 : 422 });
  const audit = await logAuditEvent(await createClient(), { companyId: session.companyId, actorId: session.userId, action: "trade_movement_ledger.exported", entityType: "trade_report", metadata: { period: period.preset, from: period.from, to: period.to, type: r.data.type, site: r.data.site, rows: r.data.totals.count } });
  if (audit.error) return NextResponse.json({ error: "The download could not be recorded, so it was not produced. Retry." }, { status: 503 });
  const bytes = await movementLedgerPdf(r.data, nodeFontLoader, { lang, period: period.preset === "custom" ? undefined : period.label, by: session.fullName ?? undefined });
  return new NextResponse(Buffer.from(bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="movement-ledger-${period.from}_${period.to}.pdf"`, "Cache-Control": "private, no-store" } });
}
