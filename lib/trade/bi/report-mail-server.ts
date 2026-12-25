import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { appUrl } from "@/lib/communications/delivery-server";
import { sendEmail } from "@/lib/communications/email";
import { mailReports } from "./report-mail";
/** Without a mail service nothing is claimed, so no report is marked as failed. */
export async function deliverTradeReports(admin: SupabaseClient) { const ready = (process.env.EMAIL_WEBHOOK_URL && process.env.EMAIL_WEBHOOK_SECRET) || process.env.RESEND_API_KEY; if (!ready) return { sent: 0, failed: 0, errors: [] as string[] }; return mailReports({ base: appUrl(), send: ({ to, subject, text, html }) => sendEmail({ to, subject, text, html }).then(r => r.success ? { success: true } : { success: false, error: r.error }), call: async (command, payload) => { const r = await admin.rpc("trade_report_worker", { p_command: command, p_payload: payload }); if (r.error) throw new Error(r.error.message); return r.data; } }); }
