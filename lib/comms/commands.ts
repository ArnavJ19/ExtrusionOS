// Events and communication (FS-13, FS-36, FS-48, FS-78, FS-86, FS-127): command schemas for public.fs_comms, the
// shared labels the screens show, and the pure rules they apply before the database re-checks them. The database takes
// the company and the actor from the session; nothing here trusts a company from the browser.
import { z } from "zod";

export const STAFF_ROLES = ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "dispatch_manager", "dispatch",
  "sales_manager", "sales", "accounts", "viewer"] as const;
export const EVENT_CONSOLE_ROLES = ["owner", "admin", "factory_manager"] as const;
export const COMMS_ADMIN_ROLES = ["owner", "admin"] as const;
export const WHATSAPP_ROLES = ["owner", "admin", "sales_manager", "sales", "accounts"] as const;

export const EVENT_TYPES = {
  "order.confirmed": "Order confirmed", "quote.sent": "Quotation sent", "approval.requested": "Approval requested", "job.completed": "Production job completed",
  "inspection.failed": "Inspection failed", "machine.breakdown": "Machine breakdown", "dispatch.gated_out": "Truck gated out", "invoice.issued": "Invoice issued",
  "payment.received": "Payment received", "invoice.overdue": "Invoice overdue", "die.due_for_nitriding": "Die due for nitriding", "die.ready": "Die ready", "brief.ready": "Owner daily brief ready"
} as const;
export type EventType = keyof typeof EVENT_TYPES;
export const SUBSCRIBERS = { tasks: "Tasks", notifications: "Notifications", whatsapp: "WhatsApp", schedule: "Press schedule", analytics: "Analytics" } as const;
export type Subscriber = keyof typeof SUBSCRIBERS;
export const DELIVERY_STATES = ["pending", "done", "skipped", "failed"] as const;

export const URGENCY = { act_now: "Act now", today: "Today", fyi: "FYI" } as const;
export type Urgency = keyof typeof URGENCY;
export const URGENCY_HELP: Record<Urgency, string> = {
  act_now: "Something has stopped or failed. Goes to your phone at once, and up the ladder if nobody acknowledges it.",
  today: "Needs your attention today. Shown in the app; add a channel if you want it elsewhere too.",
  fyi: "Good to know. Collected into one daily digest instead of interrupting you."
};
export const CHANNELS = { push: "Phone / browser push", email: "Email", whatsapp: "WhatsApp", digest: "Daily digest" } as const;
export type Channel = keyof typeof CHANNELS;
export const LEVEL_CHANNELS: Record<Urgency, Channel[]> = { act_now: ["push", "email", "whatsapp"], today: ["push", "email", "whatsapp"], fyi: ["digest", "email"] };

export const MESSAGE_TYPES = {
  order_confirmation: "Order confirmation", quote_sent: "Quotation sent", dispatch_notice: "Dispatch notice with tracking link", payment_receipt: "Payment receipt",
  payment_reminder: "Payment reminder", die_ready: "Die ready", owner_brief: "Owner's daily brief", approval_request: "Approval request (with buttons)",
  staff_alert: "Staff alert (act-now notifications)", scheduled_report: "Scheduled report link"
} as const;
export type MessageType = keyof typeof MESSAGE_TYPES;
export const CUSTOMER_MESSAGE_TYPES: MessageType[] = ["order_confirmation", "quote_sent", "dispatch_notice", "payment_receipt", "payment_reminder", "die_ready"];

export const FREQUENCIES = { daily: "Every day", weekly: "Every week", monthly: "Every month" } as const;
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

const uuid = z.string().guid();
const page = z.number().int().min(1).max(100000).optional();
const hour = z.number().int().min(0).max(23);
const search = z.string().max(80).optional();
const channelList = (allowed: readonly string[]) => z.array(z.enum(allowed as [string, ...string[]])).max(allowed.length);

export const commsCommands = {
  events_overview: z.object({}).strict(),
  events_list: z.object({ page, event_type: z.enum(Object.keys(EVENT_TYPES) as [EventType, ...EventType[]]).optional(), state: z.enum(DELIVERY_STATES).optional(), search,
    sort: z.enum(["occurred_at", "event_type", "entity_label"]).optional(), direction: z.enum(["asc", "desc"]).optional() }).strict(),
  event_get: z.object({ id: uuid }).strict(),
  delivery_retry: z.object({ id: uuid }).strict(),
  subscriber_set: z.object({ subscriber: z.enum(Object.keys(SUBSCRIBERS) as [Subscriber, ...Subscriber[]]), enabled: z.boolean() }).strict(),
  prefs_get: z.object({}).strict(),
  prefs_save: z.object({ act_now: channelList(LEVEL_CHANNELS.act_now), today: channelList(LEVEL_CHANNELS.today), fyi: channelList(LEVEL_CHANNELS.fyi),
    quiet_start: hour.nullable(), quiet_end: hour.nullable(), daily_hour: hour, email_enabled: z.boolean(), whatsapp_opt_in: z.boolean(),
    whatsapp_phone: z.string().max(20).regex(/^[0-9+ ()-]*$/, "Use digits only for the WhatsApp number").nullable() }).strict()
    .refine(v => (v.quiet_start === null) === (v.quiet_end === null) && (v.quiet_start === null || v.quiet_start !== v.quiet_end), "Quiet hours need a different start and end hour, or neither."),
  push_subscribe: z.object({ endpoint: z.string().url().max(1000).startsWith("https://"), p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{16,32}$/),
    user_agent: z.string().max(300).optional() }).strict(),
  push_unsubscribe: z.object({ endpoint: z.string().url().max(1000) }).strict(),
  ack: z.object({ notification_id: uuid }).strict(),
  deliveries: z.object({ page, channel: z.enum(["push", "email", "whatsapp", "digest"]).optional(), state: z.enum(["queued", "held", "sending", "sent", "failed", "skipped"]).optional(),
    mine: z.boolean().optional() }).strict(),
  review: z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional() }).strict(),
  type_set: z.object({ notification_type: z.string().regex(/^[a-z0-9_.:-]{1,80}$/), mode: z.enum(["active", "digest_only", "off"]), note: z.string().max(300).optional() }).strict(),
  rules_get: z.object({}).strict(),
  rule_set: z.object({ role: z.enum(STAFF_ROLES), urgency: z.enum(["act_now", "today", "fyi"]), required_channels: channelList(["push", "email", "whatsapp", "digest"]),
    bypass_quiet_hours: z.boolean() }).strict(),
  escalation_set: z.object({ enabled: z.boolean(), level1_minutes: z.number().int().min(5).max(480), level2_minutes: z.number().int().min(10).max(1440) }).strict()
    .refine(v => v.level2_minutes > v.level1_minutes, "The manager step must come after the supervisor step."),
  wa_overview: z.object({}).strict(),
  wa_type_set: z.object({ message_type: z.enum(Object.keys(MESSAGE_TYPES) as [MessageType, ...MessageType[]]), enabled: z.boolean().optional(), template_id: uuid.nullable().optional() }).strict(),
  consent_get: z.object({ customer_id: uuid }).strict(),
  consent_set: z.object({ customer_id: uuid, opted_in: z.boolean(), phone: z.string().max(20).regex(/^[0-9+ ()-]*$/).optional(), note: z.string().max(300).optional() }).strict(),
  wa_outbox: z.object({ page, status: z.enum(["queued", "sending", "sent", "delivered", "read", "failed"]).optional(),
    message_type: z.enum(Object.keys(MESSAGE_TYPES) as [MessageType, ...MessageType[]]).optional(), search }).strict(),
  wa_inbox: z.object({ page, search }).strict(),
  schedules_list: z.object({ page }).strict(),
  schedule_get: z.object({ id: uuid }).strict(),
  schedule_save: z.object({ id: uuid.optional(), name: z.string().trim().min(3).max(80), module: z.string().regex(/^[a-z][a-z0-9_]{1,59}$/), view_query: z.string().max(1500).regex(/^[A-Za-z0-9_.~%&=+-]*$/),
    frequency: z.enum(["daily", "weekly", "monthly"]), send_hour: hour, weekday: z.number().int().min(1).max(7).nullable().optional(), monthday: z.number().int().min(1).max(28).nullable().optional(),
    channel: z.enum(["email", "whatsapp"]), recipient_ids: z.array(uuid).min(1).max(20), is_active: z.boolean().optional() }).strict()
    .refine(v => v.frequency !== "weekly" || v.weekday, "Choose the weekday.").refine(v => v.frequency !== "monthly" || v.monthday, "Choose a day of the month from 1 to 28."),
  schedule_toggle: z.object({ id: uuid, is_active: z.boolean() }).strict(),
  recipients: z.object({}).strict()
};
export type CommsCommand = keyof typeof commsCommands;
export const COMMS_READS = ["events_overview", "events_list", "event_get", "prefs_get", "deliveries", "review", "rules_get", "wa_overview", "consent_get", "wa_outbox", "wa_inbox",
  "schedules_list", "schedule_get", "recipients"] as const;

// ------------------------------------------------------------------------------------------------ pure rules
/** The urgency a notification gets when its writer did not set one (mirrors private.fs_notification_levels). */
export function urgencyFromSeverity(severity: string): Urgency {
  return severity === "critical" ? "act_now" : severity === "warning" ? "today" : "fyi";
}

/** Indian numbers to WhatsApp digits with country code (mirrors private.fs_phone); null when it cannot be a phone. */
export function waPhone(input: string | null | undefined): string | null {
  const d = (input ?? "").replace(/\D/g, "");
  if (!d) return null;
  if (d.length === 10 && /^[6-9]/.test(d)) return `91${d}`;
  if (d.length === 11 && /^0[6-9]/.test(d)) return `91${d.slice(1)}`;
  if (d.length === 12 && /^91[6-9]/.test(d)) return d;
  if (d.length >= 11 && d.length <= 15 && !d.startsWith("0")) return d;
  return null;
}

/** Whether an IST hour falls in quiet hours that may wrap midnight (22 to 7). Mirrors private.in_quiet_hours. */
export function inQuietHours(start: number | null, end: number | null, istHour: number) {
  if (start === null || end === null) return false;
  return start < end ? istHour >= start && istHour < end : istHour >= start || istHour < end;
}

/** The next send time of a schedule after `after` on the IST calendar (mirrors private.fs_report_next). */
export function nextReportRun(frequency: "daily" | "weekly" | "monthly", sendHour: number, weekday: number | null, monthday: number | null, after: Date): Date {
  const IST = 330 * 60 * 1000;
  const local = new Date(after.getTime() + IST);
  const base = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  for (let i = 0; i <= 62; i++) {
    const day = new Date(base + i * 86400e3);
    const at = new Date(day.getTime() + sendHour * 3600e3 - IST);
    const isoDow = ((day.getUTCDay() + 6) % 7) + 1;
    if (at > after && (frequency === "daily" || (frequency === "weekly" && isoDow === weekday) || (frequency === "monthly" && day.getUTCDate() === monthday))) return at;
  }
  throw new Error("No send date found for this schedule.");
}

export function describeSchedule(s: { frequency: string; send_hour: number; weekday?: number | null; monthday?: number | null }) {
  const h = `${String(s.send_hour).padStart(2, "0")}:00`;
  if (s.frequency === "weekly") return `Every ${WEEKDAYS[(s.weekday ?? 1) - 1]} at ${h}`;
  if (s.frequency === "monthly") return `On day ${s.monthday} of every month at ${h}`;
  return `Every day at ${h}`;
}

/** A saved database view (the list page's URL query) to the export query public.fs_export_rows takes. */
export function exportQueryFromView(viewQuery: string) {
  const params = new URLSearchParams(viewQuery);
  const filters: Record<string, string> = {};
  for (const [key, value] of params) {
    if (!value) continue;
    if (key === "status") filters.status = value;
    else if (key === "secondary") filters.secondary = value;
    else if (/^(customer_id|profile_id|order_id|quote_id|production_job_id|inventory_item_id|expense_ledger_id|source_record_id|material_id|job_id)$/.test(key)
      && /^[0-9a-f-]{36}$/i.test(value)) filters[key] = value;
  }
  // The list page's own URL keys (lib/preferences/workspace-preferences.ts viewStateParams).
  const date = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  return {
    search: (params.get("search") ?? "").trim().slice(0, 100), filters, sort: (params.get("sort") ?? "").replace(/[^a-z0-9_]/g, ""),
    direction: params.get("direction") === "desc" ? "desc" : "asc", date_from: date(params.get("dateFrom")), date_to: date(params.get("dateTo"))
  };
}

export const indianDateTime = (value: string | null | undefined) => value ? new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value)) : "—";
