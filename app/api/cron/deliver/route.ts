import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/jobs/cron-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { deliverAll } from "@/lib/communications/delivery-server";
import { submitQueuedGstDocuments } from "@/lib/compliance/gst-submission";
import { runTradeInbox, runTradeSales } from "@/lib/trade/inbox-server";
import { deliverTradeMessages } from "@/lib/trade/messages-server";
import { deliverTradeReports } from "@/lib/trade/bi/report-mail-server";
import { logEvent } from "@/lib/observability/log";

// FS-127: the delivery worker. The database decides what goes to whom (public.fs_comms_worker 'tick' every two
// minutes by pg_cron); this route sends what is leased to it by push, email and WhatsApp and records each result.
// Called by private.fs_comms_poke through pg_net when the operator has set it up, by the daily Vercel cron as a
// backstop, and never by a browser: it needs "Authorization: Bearer $CRON_SECRET".
export const dynamic = "force-dynamic";
// The AI may need most of a minute for one message. What is cut off here is offered again by the database.
export const maxDuration = 120;

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Not authorised" }, { status: 401 });
  }
  const started = Date.now();
  try {
    const admin = createAdminClient(), summary = await deliverAll(admin), files = await runTradeInbox(admin), dealers = await deliverTradeMessages(admin), sales = await runTradeSales(admin), answers = sales.read ? await deliverTradeMessages(admin) : { sent: 0, failed: 0, errors: [] }, reports = await deliverTradeReports(admin);
    summary.errors.push(...files.errors, ...sales.errors);
    for (const d of [dealers, answers]) { summary.sent += d.sent; summary.failed += d.failed; summary.errors.push(...d.errors); }
    summary.sent += reports.sent; summary.failed += reports.failed; summary.errors.push(...reports.errors);
    // FS-24: e-invoices and e-way bills queued when a document was issued or a vehicle released.
    const gst = await submitQueuedGstDocuments(admin).catch(() => ({ accepted: 0, waiting: 0, attention: 0, errors: 1 }));
    logEvent(summary.errors.length ? "warn" : "info", "delivery.finished", { sent: summary.sent, failed: summary.failed, skipped: summary.skipped, errors: summary.errors.length, ms: Date.now() - started });
    return NextResponse.json({ sent: summary.sent, failed: summary.failed, skipped: summary.skipped, channels: summary.channels, errors: summary.errors.length, gst },
      { status: summary.errors.length || gst?.errors ? 207 : 200 });
  } catch {
    logEvent("error", "delivery.not_configured", { ms: Date.now() - started });
    return NextResponse.json({ error: "The delivery worker is not configured on this deployment" }, { status: 500 });
  }
}
