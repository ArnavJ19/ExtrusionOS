import { createHmac } from "node:crypto";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { identity, webhookEvents } from "./models";
import { webhookDestinations, webhookSigningSecret } from "./server";

const deliveries = z.array(z.object({ id: identity, lease: identity, company: identity, customer: identity,
  subscription: identity, destination: z.string(), event: z.enum(webhookEvents), data: z.record(z.string(), z.unknown()),
  created_at: z.string() }).strict()).max(10);

export async function deliverCustomerWebhooks(admin: SupabaseClient, send: typeof fetch = fetch) {
  if (!webhookSigningSecret("configuration-check") || !process.env.FS_CUSTOMER_WEBHOOK_DESTINATIONS) {
    return { processed: 0, delivered: 0, errors: 0, state: "unconfigured" };
  }
  const claim = await admin.rpc("fs_customer_webhook_worker", { p_command: "claim", p_id: null, p_lease: null, p_result: null });
  const parsed = deliveries.safeParse(claim.data);
  if (claim.error || !parsed.success) return { processed: 0, delivered: 0, errors: 1, state: "unavailable" };
  const outcomes = await Promise.allSettled(parsed.data.map(async event => {
    const destination = webhookDestinations(event.company, event.customer).find(d => d.label === event.destination);
    const secret = webhookSigningSecret(event.subscription);
    let outcome = "configuration_unavailable";
    if (destination && secret) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const body = JSON.stringify({ id: event.id, type: event.event, created_at: event.created_at, data: event.data });
      const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
      try {
        const response = await send(destination.url, {
          method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000),
          headers: { "Content-Type": "application/json", "X-EOS-Delivery": event.id,
            "X-EOS-Timestamp": timestamp, "X-EOS-Signature": `sha256=${signature}` }, body
        });
        outcome = response.ok ? "delivered" : "http_error";
        void response.body?.cancel().catch(() => {});
      } catch {
        outcome = "network_error";
      }
    }
    const finish = await admin.rpc("fs_customer_webhook_worker", {
      p_command: "finish", p_id: event.id, p_lease: event.lease, p_result: outcome
    });
    return outcome === "delivered" && !finish.error && finish.data?.confirmed === true;
  }));
  const delivered = outcomes.filter(r => r.status === "fulfilled" && r.value).length;
  return { processed: outcomes.length, delivered, errors: outcomes.length - delivered, state: "processed" };
}
