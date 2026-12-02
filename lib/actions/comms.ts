"use server";

// FS-127: "Deliver now" for owners and admins on the event and WhatsApp consoles. Vercel Hobby runs crons once a day,
// so without pg_net poking /api/cron/deliver this is how queued push, email and WhatsApp go out at once. The session
// is checked here and the service-role client is used only after that, on the server.
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { deliverAll, providerStatus } from "@/lib/communications/delivery-server";

export type DeliverNowResult = { success: true; sent: number; failed: number; skipped: number; channels: string[]; errors: number } | { success: false; error: string };

export async function deliverNowAction(): Promise<DeliverNowResult> {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin"].includes(context.role)) return { success: false, error: "Only an owner or admin can run delivery." };
    const summary = await deliverAll(createAdminClient());
    for (const path of ["/events", "/notifications/deliveries", "/communications/business", "/communications/business/outbox", "/reports/scheduled"]) {
      try { revalidatePath(path); } catch { /* the delivery outcome stands */ }
    }
    return { success: true, sent: summary.sent, failed: summary.failed, skipped: summary.skipped, channels: summary.channels, errors: summary.errors.length };
  } catch {
    return { success: false, error: "Delivery could not run. Check that the server is configured and retry." };
  }
}

/** Which providers this deployment can use (no secrets, only whether each is set). */
export async function providerStatusAction() {
  const context = await getSessionContext();
  if (context.dealerId) return null;
  const s = providerStatus();
  return { email: s.email, whatsapp: s.whatsapp, whatsapp_webhook: s.whatsapp_webhook, push: s.push, push_public_key: s.push_public_key };
}
