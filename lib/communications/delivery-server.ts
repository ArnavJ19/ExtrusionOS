// Server only: wires the delivery runner to the providers configured in the environment.
import { sendEmail } from "./email";
import { sendTemplate, whatsAppConfig } from "./whatsapp-cloud";
import { sendPush, vapidConfig } from "./web-push";
import { runDelivery, type DeliveryDeps } from "./delivery";
import { databaseSheet, isExportableModule } from "@/lib/exports/database-export";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { UserRole } from "@/types/app";

export function appUrl() {
  return (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000")).replace(/\/+$/, "");
}

export function providerStatus() {
  return {
    email: Boolean((process.env.EMAIL_WEBHOOK_URL && process.env.EMAIL_WEBHOOK_SECRET) || (process.env.RESEND_API_KEY && process.env.EMAIL_FROM)),
    whatsapp: Boolean(whatsAppConfig()),
    whatsapp_webhook: Boolean(process.env.WHATSAPP_APP_SECRET && process.env.WHATSAPP_VERIFY_TOKEN),
    push: Boolean(vapidConfig()),
    push_public_key: vapidConfig()?.publicKey ?? null
  };
}

export function deliveryDeps(): DeliveryDeps {
  const wa = whatsAppConfig(), vapid = vapidConfig(), status = providerStatus();
  return {
    appUrl: appUrl(),
    sendEmail: status.email ? sendEmail : null,
    sendWhatsApp: wa ? message => sendTemplate(wa, message) : null,
    sendPush: vapid ? (subscription, message, urgency) => sendPush(subscription, message, vapid, { urgency }) : null,
    reportSheet: (module, role, rows, title) => isExportableModule(module) ? databaseSheet(module, role as UserRole, rows, title) : null
  };
}

export function deliverAll(admin: SupabaseClient, options?: { tick?: boolean; limit?: number }) {
  return runDelivery(admin, deliveryDeps(), options);
}
