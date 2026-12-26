import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/jobs/cron-auth";
import { jobScheduleSchema } from "@/lib/jobs/registry";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/communications/email";
import { deliverOwnerBriefs } from "@/lib/intelligence/brief-delivery";
import { synchronizeBankFeed } from "@/lib/financials/bank-feed";
import { deliverCustomerWebhooks } from "@/lib/customer-service/webhooks";
import { logEvent } from "@/lib/observability/log";

// AP-001: Vercel Cron calls GET /api/cron/<hourly|nightly|morning> with "Authorization: Bearer $CRON_SECRET".
// Service-only jobs and delivery queues run only on this authenticated server route.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request, { params }: { params: Promise<{ schedule: string }> }) {
  if (!isAuthorizedCronRequest(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Not authorised" }, { status: 401 });
  }
  const schedule = jobScheduleSchema.safeParse((await params).schedule);
  if (!schedule.success) return NextResponse.json({ error: "Unknown schedule" }, { status: 404 });
  const started = Date.now();
  try {
    const admin = createAdminClient();
    const result = await admin.rpc("ap_jobs_cron", { p_payload: { schedule: schedule.data } });
    if (result.error) {
      logEvent("error", "cron.start_failed", { schedule: schedule.data, code: result.error.code ?? null, ms: Date.now() - started });
      return NextResponse.json({ error: "The job runner could not start", code: result.error.code ?? null }, { status: 500 });
    }
    const runs = ((result.data as { runs?: Array<{ job_key: string; state: string; run_id?: string }> })?.runs ?? []).map(run => ({ job_key: run.job_key, state: run.state, run_id: run.run_id ?? null }));
    // FS-38: the morning run also hands the queued owner briefs to the email provider (queued by intelligence.morning).
    const briefs = schedule.data === "morning" ? await deliverOwnerBriefs(admin, sendEmail).catch(() => ({ sent: 0, failed: 0, error: "delivery failed" })) : undefined;
    const bankFeed = schedule.data === "morning" || schedule.data === "hourly"
      ? await synchronizeBankFeed(admin).catch(() => ({ state: "failed" }))
      : null;
    const webhooks = schedule.data === "nightly" ? null : await deliverCustomerWebhooks(admin).catch(() => ({ errors: 1, state: "unavailable" }));
    // Dealers: expired holds, late transfers, follow-ups and alert escalation. A database without the module has nothing to sweep.
    const trade = schedule.data === "nightly" ? null : await admin.rpc("trade_sweep_run").then(r => r.error ? { state: ["PGRST202", "42883"].includes(r.error.code) ? "not_installed" : "failed" } : { state: "done" }, () => ({ state: "failed" }));
    const partial = trade?.state === "failed" || runs.some(run => run.state === "failed") || bankFeed?.state === "failed" || (webhooks?.errors ?? 0) > 0;
    logEvent(partial ? "warn" : "info", "cron.finished", { schedule: schedule.data, jobs: runs.length, failed: runs.filter(run => run.state === "failed").length,
      webhook_errors: webhooks?.errors ?? 0, bank_feed: bankFeed?.state ?? null, ms: Date.now() - started });
    return NextResponse.json({ schedule: schedule.data, runs, webhooks, ...(briefs ? { briefs } : {}), ...(bankFeed ? { bankFeed } : {}), ...(trade ? { trade } : {}) },
      { status: partial ? 207 : 200 });
  } catch {
    logEvent("error", "cron.not_configured", { schedule: schedule.data, ms: Date.now() - started });
    return NextResponse.json({ error: "The job runner is not configured on this deployment" }, { status: 500 });
  }
}
