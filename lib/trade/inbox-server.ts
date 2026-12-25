import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { whatsAppConfig } from "@/lib/communications/whatsapp-cloud";
import { runInboxFiles, type InboxDeps } from "./inbox";
import { aiConfig } from "./ai";
import { ocrFrom } from "./inbox-files";
import { runSales } from "./sales";

export const INBOX_BUCKET = "trade-inbox";
export function inboxDeps(admin: SupabaseClient): InboxDeps {
  return { whatsApp: whatsAppConfig(), ocr: ocrFrom(),
    call: async (command, payload) => { const r = await admin.rpc("trade_inbox_worker", { p_command: command, p_payload: payload }); if (r.error) throw new Error(`${command}: ${r.error.message}`); return r.data as any; },
    // The path is the file's own number, so storing it twice writes the same file.
    store: async (path, bytes, mime) => { const r = await admin.storage.from(INBOX_BUCKET).upload(path, bytes, { contentType: mime, upsert: true }); if (r.error) throw new Error("The file could not be stored"); } };
}
/** The AI's saved work: at most three readings at a time, so a slow model does not outlast the request. */
export const runTradeSales = (admin: SupabaseClient, limit = 3) => runSales({ config: aiConfig(), call: inboxDeps(admin).call }, limit);
export const runTradeInbox = (admin: SupabaseClient, limit = 10) => runInboxFiles(inboxDeps(admin), limit);
