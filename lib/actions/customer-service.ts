"use server";

import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { currencies, dateInput, exportStatuses, exportPaymentStatuses, identity, incoterms, shippingModes,
  webhookEvents, type ServiceResult } from "@/lib/customer-service/models";
import { serviceRpc, serviceHash, serviceToken, verifiedPaymentUrl, webhookDestinations, webhookSigningSecret,
  type ServiceRpc } from "@/lib/customer-service/server";

const optionalId = z.union([z.literal("").transform(() => undefined), identity]).optional();
const optionalDate = z.union([z.literal("").transform(() => undefined), dateInput]).optional();
const text = (length: number) => z.string().trim().max(length);
const money = z.coerce.number().finite().nonnegative().max(999999999999);
const percent = z.coerce.number().finite().min(0).max(100);
const expiry = z.string().datetime({ offset: true });
const slug = z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/);
const jsonItems = z.string().max(6000).transform((value, context) => {
  try { return JSON.parse(value) as unknown; }
  catch { context.addIssue({ code: "custom", message: "Enter valid line values" }); return z.NEVER; }
});

const commands = z.discriminatedUnion("action", [
  z.object({ action: z.literal("customer.decide"), order_id: identity, id: identity,
    decision: z.enum(["approved", "changes_requested"]), text: text(1000).optional() }),
  z.object({ action: z.literal("customer.reorder"), order_id: identity, id: identity, text: text(1000).optional() }),
  z.object({ action: z.literal("staff.ncr.close"), order_id: identity, id: identity, label: text(160).min(8) }),
  z.object({ action: z.literal("staff.reorder.review"), order_id: identity, id: identity, kind: z.enum(["under_review", "closed"]) }),
  z.object({ action: z.literal("staff.pay.save"), order_id: identity, id: identity,
    url: z.string().url().max(1500), amount: money.positive(), expires_at: expiry }),
  z.object({ action: z.literal("dealer.favourite"), profile: identity, saved: z.enum(["true","false"]).transform(v => v === "true") }),
  z.object({ action: z.literal("dealer.order"), id: identity, items: jsonItems.pipe(z.array(z.object({
    profile: identity, kg: z.number().positive().max(1000000)
  }).strict()).min(1).max(20)) }),
  z.object({ action: z.literal("dealer-admin.account"), dealer: identity, customer: identity, slab: text(80).min(1) }),
  z.object({ action: z.literal("dealer-admin.rate"), dealer: identity, profile: identity, rate: money.positive().max(9999999999) }),
  z.object({ action: z.literal("dealer-admin.scheme"), dealer: identity, quarter: dateInput, target: money.positive(),
    discount: percent, slabs: jsonItems.pipe(z.array(z.object({ kg: z.number().positive(), discount: z.number().min(0).max(100) })
      .strict()).min(1).max(10)) }),
  z.object({ action: z.literal("integration.key.create"), customer: identity, label: text(80).min(1),
    limit: z.coerce.number().int().min(1).max(600), expires_at: expiry }),
  z.object({ action: z.literal("integration.key.revoke"), customer: identity, id: identity }),
  z.object({ action: z.literal("integration.webhook.subscribe"), customer: identity, destination: slug,
    events: z.array(z.enum(webhookEvents)).min(1).max(2) }),
  z.object({ action: z.literal("integration.webhook.revoke"), customer: identity, id: identity }),
  z.object({ action: z.literal("tender.link"), id: identity, order: optionalId, quote: optionalId }),
  z.object({ action: z.literal("export.save"), id: optionalId, order: optionalId, quote: optionalId, country: text(80).min(2),
    incoterm: z.enum(incoterms), mode: z.enum(shippingModes), status: z.enum(exportStatuses), payment: z.enum(exportPaymentStatuses),
    currency: z.enum(currencies), value: money, estimated: optionalDate, actual: optionalDate, loading: text(120), discharge: text(120),
    container: text(80), seal: text(80), shipping_bill: text(100), invoice: text(100) }),
  z.object({ action: z.literal("export.file.verify"), id: identity, file: identity })
]);

const rpcForArea: Record<string, ServiceRpc> = {
  customer: "fs_customer_service", staff: "fs_service_staff_orders", dealer: "fs_dealer_service",
  "dealer-admin": "fs_dealer_service_admin", integration: "fs_customer_integration_admin",
  tender: "fs_commercial_register", export: "fs_commercial_register"
};

const messages: Record<string, string> = {
  "customer.decide": "Your decision was recorded.",
  "customer.reorder": "Your reorder request is with the sales team.",
  "staff.ncr.close": "NCR closure recorded.",
  "staff.reorder.review": "Reorder status saved.",
  "staff.pay.save": "Payment link issued for the current balance.",
  "dealer.favourite": "Favourites updated.",
  "dealer.order": "Dealer order submitted for factory review.",
  "dealer-admin.account": "Dealer account and slab saved.",
  "dealer-admin.rate": "Dealer rate published.",
  "dealer-admin.scheme": "Quarterly scheme saved.",
  "integration.key.create": "API key created. Copy the key now and share it through your approved channel.",
  "integration.key.revoke": "API key revoked.",
  "integration.webhook.subscribe": "Webhook subscribed. Copy the signing secret now.",
  "integration.webhook.revoke": "Webhook subscription revoked.",
  "tender.link": "Tender linked to its commercial records.",
  "export.save": "Export record saved.",
  "export.file.verify": "Export document verified."
};

export async function customerServiceAction(form: FormData): Promise<ServiceResult> {
  const values: Record<string, unknown> = Object.fromEntries(form.entries());
  if (values.action === "integration.webhook.subscribe") values.events = form.getAll("events");
  const parsed = commands.safeParse(values);
  if (!parsed.success) return { success: false, message: `Check ${String(parsed.error.issues[0]?.path[0] ?? "the form")} and try again.` };
  const { action, ...input } = parsed.data;
  const [area, ...operation] = action.split(".");
  const command = operation.join(".");
  const payload: Record<string, unknown> = { ...input };
  let secret: string | undefined;
  try {
    if (parsed.data.action === "staff.pay.save") {
      const url = verifiedPaymentUrl(parsed.data.url);
      if (!url) return { success: false, message: "Use a payment link from a configured HTTPS payment provider." };
      payload.url = url;
    }
    if (parsed.data.action === "integration.key.create") {
      secret = serviceToken();
      payload.hash = serviceHash(secret);
      payload.prefix = secret.slice(0, 15);
    }
    if (parsed.data.action === "integration.webhook.subscribe") {
      const context = await getSessionContext();
      const selected = parsed.data;
      if (!webhookDestinations(context.companyId, selected.customer).some(d => d.label === selected.destination)) {
        return { success: false, message: "Choose a destination configured for this customer." };
      }
    }
    const { data, error } = await serviceRpc<{ id: string; reference?: string; order_number?: string }>(rpcForArea[area],
      command, payload, area === "export" || area === "tender" ? area : undefined);
    if (error || !data) {
      const message = error?.code === "22023" || error?.code === "23514" || error?.code === "P0002"
        ? (error.message.startsWith("new row") ? "Check the required values and try again." : error.message)
        : error?.code === "23505" ? "A matching record already exists. Refresh the register and review it."
        : error?.code === "23503" ? "Choose linked records from the same company and customer."
        : "This action is unavailable. Refresh the page and check your access.";
      return { success: false, message };
    }
    if (action === "integration.webhook.subscribe") secret = webhookSigningSecret(data.id) ?? undefined;
    return { success: true, message: messages[action], reference: data.reference ?? data.order_number, secret };
  } catch {
    return { success: false, message: "The result could not be confirmed. Refresh the record before trying again." };
  }
}
