import "server-only";
import { randomUUID } from "node:crypto";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { tradeError } from "./errors";
import { aiConfig, extractRequirement, sectionTerms, toLines, withFiles, type CommandLine } from "./ai";

type Result = { success: true; data: any } | { success: false; error: string; code?: string };

/** Reads one enquiry with the configured model and hands the lines to the database, which checks every one of them. */
export async function readEnquiry(id: string): Promise<Result> {
  try {
    await getSessionContext(); const client = await createClient();
    const read = (view: string, params: Record<string, unknown>) => client.rpc("trade_read", { p_view: view, p_params: params as never });
    const doc = await read("doc.get", { id });
    if (doc.error) return { success: false, ...tradeError(doc.error) };
    // The enquiry names its dealer; everything after this stays inside that dealer.
    const unit_id = (doc.data as any).unit.id as string, ctx = await read("context", { unit_id });
    if ((ctx.data as any)?.ai_company !== true) return { success: false, error: "Omalco has not allowed external AI. Enter the lines yourself." };
    if ((ctx.data as any)?.unit?.settings?.ai_enabled !== true) return { success: false, error: "AI reading is switched off in Module settings. Enter the lines yourself." };
    const enquiry = doc.data as any, messages = withFiles(enquiry.messages ?? []);
    if (!messages.some(m => m.direction === "in")) return { success: false, error: "There is no customer message to read." };
    const command = (name: string, payload: Record<string, unknown>) => client.rpc("trade_command", { p_command: name, p_payload: { ...payload, unit_id, request_id: randomUUID() } as never });
    const config = aiConfig();
    if (!config) { await command("ai.log", { id, purpose: "extraction", model: "none", outcome: "not_configured" }); return { success: false, error: "The AI service is not configured on this server. Enter the lines yourself." }; }
    const known = await read("enquiry.catalogue", { unit_id, terms: sectionTerms(messages) });
    if (known.error) return { success: false, ...tradeError(known.error) };
    const existing: CommandLine[] = (enquiry.lines ?? []).map((l: any) => ({ description: l.description ?? "", section: l.data?.section ?? l.sku ?? null, qty: l.qty === null ? null : String(l.qty), uom: l.uom, length: l.length_mm === null ? null : String(l.length_mm), length_unit: l.length_mm === null ? null : "mm", finish: l.data?.finish ?? null, colour: l.data?.colour ?? null, note: l.data?.note ?? null }));
    const { data, run, error } = await extractRequirement(config, messages, known.data as any, existing);
    await command("ai.log", { id, purpose: "extraction", ...run });
    if (!data) return { success: false, error: error ?? "The message could not be read. Enter the lines yourself." };
    const lines = toLines(data, existing);
    if (!lines.length) return { success: false, error: "The message holds no material requirement. Reply to the customer yourself." };
    const saved = await command("enquiry.lines", { id, entry: "ai", language: data.language, intent: data.intent, lines });
    return saved.error ? { success: false, ...tradeError(saved.error) } : { success: true, data: saved.data };
  } catch { return { success: false, error: "The message could not be read. Enter the lines yourself." }; }
}
