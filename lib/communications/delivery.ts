// FS-127 / FS-48 / FS-78: the server half of delivery. The database decides what goes to whom (public.fs_comms_worker
// 'tick' and 'claim', leased for five minutes); this sends each item through its provider and records the result.
// Only channels with a configured provider are claimed, so nothing is marked failed because a key is missing.
// Server only: called with the service-role client by /api/cron/deliver and the owner's "Deliver now" action.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmailPayload, EmailResult } from "./email.ts";
import type { TemplateMessage, WhatsAppSendResult } from "./whatsapp-cloud.ts";
import type { PushResult, PushSubscription } from "./web-push.ts";
import { buildXlsx, XLSX_MIME } from "../exports/xlsx.ts";
import { exportQueryFromView } from "../comms/commands.ts";
import { dbText } from "../trade/db-text.ts";

type Template = { name: string | null; language: string | null; approved: boolean; enabled?: boolean } | null;
type Delivery = { id: string; channel: "email" | "push" | "whatsapp"; attempts: number; title: string; body: string | null; link: string | null; urgency: string; notification_id: string;
  email: string | null; name: string | null; phone: string | null; template: Template; push: PushSubscription[] };
type Outbound = { id: string; phone: string; message_type: string; body: string; params: string[] | null; buttons: string[] | null; attempts: number; template: Template; enabled: boolean };
type ReportRun = { id: string; schedule_id: string; name: string; module: string; view_query: string; channel: "email" | "whatsapp"; window: string; company_id: string; recipient_id: string;
  recipient_name: string | null; email: string | null; phone: string | null; whatsapp_opt_in: boolean; role: string; template: Template };

export type DeliveryDeps = {
  appUrl: string;
  sendEmail: ((payload: EmailPayload) => Promise<EmailResult>) | null;
  sendWhatsApp: ((message: TemplateMessage) => Promise<WhatsAppSendResult>) | null;
  sendPush: ((subscription: PushSubscription, message: { title: string; body: string | null; url: string | null; tag?: string }, urgency: "high" | "normal") => Promise<PushResult>) | null;
  /** Turns a module's rows into an Excel file for the recipient's role (lib/exports/database-export). */
  reportSheet: (module: string, role: string, rows: Record<string, unknown>[], title: string) => Parameters<typeof buildXlsx>[0][number] | null;
};

export type DeliverySummary = { tick: unknown; sent: number; failed: number; skipped: number; channels: string[]; errors: string[] };

const absolute = (appUrl: string, link: string | null) => !link ? appUrl : /^https?:\/\//.test(link) ? link : `${appUrl}${link.startsWith("/") ? "" : "/"}${link}`;

export async function runDelivery(admin: SupabaseClient, deps: DeliveryDeps, options: { tick?: boolean; limit?: number } = {}): Promise<DeliverySummary> {
  const rpc = async (command: string, payload: Record<string, unknown>) => {
    const result = await admin.rpc("fs_comms_worker", { p_command: command, p_payload: payload });
    if (result.error) throw new Error(`${command}: ${result.error.message}`);
    return result.data as any;
  };
  const summary: DeliverySummary = { tick: null, sent: 0, failed: 0, skipped: 0, channels: [], errors: [] };
  if (options.tick !== false) summary.tick = await rpc("tick", {});
  const channels = [deps.sendEmail ? "email" : null, deps.sendPush ? "push" : null, deps.sendWhatsApp ? "whatsapp" : null].filter(Boolean) as string[];
  summary.channels = channels;
  if (!channels.length) return summary;
  const claim = await rpc("claim", { limit: options.limit ?? 50, channels }) as { deliveries: Delivery[]; whatsapp: Outbound[]; reports: ReportRun[] };
  const appUrl = deps.appUrl.replace(/\/+$/, "");
  const count = (ok: boolean) => { if (ok) summary.sent++; else summary.failed++; };

  for (const d of claim.deliveries ?? []) {
    const link = absolute(appUrl, d.link);
    try {
      if (d.channel === "email") {
        if (!d.email) { await rpc("mark_delivery", { id: d.id, ok: false, error: "No email address", permanent: true }); count(false); continue; }
        const r = await deps.sendEmail!({ to: d.email, subject: `${d.urgency === "act_now" ? "[Act now] " : ""}${d.title}`.slice(0, 200),
          text: `${d.body ?? ""}\n\nOpen in ExtrusionOS: ${link}\n\nYou receive this because of your notification settings: ${appUrl}/notifications/preferences` });
        await rpc("mark_delivery", r.success ? { id: d.id, ok: true, provider_ref: r.id ?? null } : { id: d.id, ok: false, error: r.error });
        count(r.success);
      } else if (d.channel === "push") {
        if (!d.push?.length) { await rpc("mark_delivery", { id: d.id, ok: false, error: "No registered device", permanent: true }); count(false); continue; }
        let delivered = false, gone = 0; const problems: string[] = [];
        for (const sub of d.push) {
          const r = await deps.sendPush!(sub, { title: dbText(sub.lang === "hi" ? "hi" : "en", d.title), body: d.body, url: d.link, tag: d.notification_id }, d.urgency === "act_now" ? "high" : "normal");
          if (r.ok) { delivered = true; await rpc("push_ok", { endpoint: sub.endpoint }); }
          else { problems.push(r.error ?? `status ${r.status}`); if (r.gone) { gone++; await rpc("push_gone", { endpoint: sub.endpoint }); } }
        }
        await rpc("mark_delivery", delivered ? { id: d.id, ok: true } : { id: d.id, ok: false, error: problems.join("; ").slice(0, 300), permanent: gone === d.push.length });
        count(delivered);
      } else if (d.channel === "whatsapp") {
        const problem = !d.phone ? "No WhatsApp number" : !d.template?.enabled ? "Staff alerts on WhatsApp are switched off" : !d.template?.name || !d.template.approved
          ? "The staff alert template is not approved by WhatsApp yet" : null;
        if (problem) { await rpc("mark_delivery", { id: d.id, ok: false, error: problem, permanent: true }); count(false); continue; }
        const params = [d.title, d.body ?? "", link];
        const r = await deps.sendWhatsApp!({ to: d.phone!, template: { name: d.template!.name!, language: d.template!.language ?? "en" }, params });
        await rpc("mark_delivery", { id: d.id, ok: r.ok, provider_ref: r.ok ? r.id : null, error: r.ok ? null : r.error, permanent: r.ok ? false : r.permanent,
          phone: d.phone, body: params.join(" · ").slice(0, 4096) });
        count(r.ok);
      }
    } catch (error) {
      summary.errors.push(error instanceof Error ? error.message : "delivery failed");
    }
  }

  for (const o of claim.whatsapp ?? []) {
    try {
      const problem = !o.enabled ? "This message type is switched off" : !o.template?.name || !o.template.approved ? `Template for ${o.message_type.replace(/_/g, " ")} is not approved by WhatsApp yet` : null;
      if (problem) { await rpc("mark_outbound", { id: o.id, ok: false, error: problem, permanent: true, app_url: appUrl }); count(false); continue; }
      const params = (o.params ?? []).map(p => String(p ?? "-").replace("{{app_url}}", appUrl));
      const r = await deps.sendWhatsApp!({ to: o.phone, template: { name: o.template!.name!, language: o.template!.language ?? "en" }, params, buttons: o.buttons ?? undefined });
      await rpc("mark_outbound", r.ok ? { id: o.id, ok: true, provider_ref: r.id, app_url: appUrl } : { id: o.id, ok: false, error: r.error, permanent: r.permanent, app_url: appUrl });
      count(r.ok);
    } catch (error) {
      summary.errors.push(error instanceof Error ? error.message : "whatsapp failed");
    }
  }

  for (const run of claim.reports ?? []) {
    try {
      const data = await rpc("report_rows", { run_id: run.id, query: exportQueryFromView(run.view_query), limit: 2000 }) as { denied?: boolean; reason?: string; rows?: Record<string, unknown>[]; count?: number; truncated?: boolean };
      if (data.denied) { await rpc("mark_report", { id: run.id, state: "skipped", error: data.reason ?? "Not permitted" }); summary.skipped++; continue; }
      const rows = data.rows ?? [];
      const title = `${run.name} · ${run.window.replace("T", " ")}:00 IST${data.truncated ? ` · first ${rows.length} of ${data.count} rows` : ""}`;
      const sheet = deps.reportSheet(run.module, run.role, rows, title);
      if (!sheet) { await rpc("mark_report", { id: run.id, state: "failed", error: "This list cannot be exported" }); count(false); continue; }
      const file = buildXlsx([sheet]);
      const filename = `${run.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "report"}-${run.window.slice(0, 10)}.xlsx`;
      if (run.channel === "email") {
        if (!run.email) { await rpc("mark_report", { id: run.id, state: "failed", error: "Recipient has no email address" }); count(false); continue; }
        const r = await deps.sendEmail!({ to: run.email, subject: `${run.name} (${rows.length} rows)`, text: `Hello ${run.recipient_name ?? ""},\n\nYour scheduled report "${run.name}" is attached (${rows.length} rows${data.truncated ? `, first 2000 of ${data.count}` : ""}).\nThe rows are what your role can see today.\n\nManage your schedules: ${appUrl}/reports/scheduled`,
          attachments: [{ filename, content: Buffer.from(file).toString("base64") }] });
        await rpc("mark_report", r.success ? { id: run.id, state: "sent", rows: rows.length } : { id: run.id, state: "retry", error: r.error, rows: rows.length });
        count(r.success);
      } else {
        const problem = !run.whatsapp_opt_in || !run.phone ? "Recipient has not opted in to WhatsApp" : !run.template?.enabled ? "Scheduled reports on WhatsApp are switched off"
          : !run.template?.name || !run.template.approved ? "The scheduled report template is not approved by WhatsApp yet" : null;
        if (problem) { await rpc("mark_report", { id: run.id, state: "failed", error: problem }); count(false); continue; }
        const path = `${run.company_id}/${run.schedule_id}/${run.id}.xlsx`;
        const upload = await admin.storage.from("report-exports").upload(path, Buffer.from(file), { contentType: XLSX_MIME, upsert: true });
        if (upload.error) { await rpc("mark_report", { id: run.id, state: "retry", error: "The file could not be stored" }); count(false); continue; }
        const signed = await admin.storage.from("report-exports").createSignedUrl(path, 7 * 86400);
        if (signed.error || !signed.data?.signedUrl) { await rpc("mark_report", { id: run.id, state: "retry", error: "The download link could not be created" }); count(false); continue; }
        const params = [run.recipient_name?.split(" ")[0] ?? "there", run.name, String(rows.length), signed.data.signedUrl];
        const r = await deps.sendWhatsApp!({ to: run.phone!, template: { name: run.template!.name!, language: run.template!.language ?? "en" }, params });
        await rpc("mark_report", { id: run.id, state: r.ok ? "sent" : r.permanent ? "failed" : "retry", rows: rows.length, file_path: path, error: r.ok ? null : r.error,
          phone: run.phone, body: params.slice(0, 3).join(" · ") });
        count(r.ok);
      }
    } catch (error) {
      summary.errors.push(error instanceof Error ? error.message : "report failed");
      await rpc("mark_report", { id: run.id, state: "retry", error: "The report could not be built" }).catch(() => undefined);
    }
  }
  return summary;
}
