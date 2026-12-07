"use server";

import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { markQuotationSuggestionSchema, quotationSuggestionStatus, saveReportConfigurationSchema, whatsappRecordSchema } from "@/lib/validations/commercial-records";

const savedReportResult = z.object({
  id: z.string().guid(),
  report_name: z.string(),
  data_source: z.string(),
  visibility: z.string(),
  created_at: z.string(),
  config_json: z.record(z.string(), z.unknown()),
});

export async function markQuotationSuggestionAction(input: unknown) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !can(context.role, "create", "ai_assistant")) {
      return { success: false as const, error: "You do not have permission to review this suggestion." };
    }
    const parsed = markQuotationSuggestionSchema.safeParse(input);
    if (!parsed.success) return { success: false as const, error: "Check the suggestion and try again." };
    const db = await createClient();
    const result = await db.rpc("mark_quotation_suggestion", {
      p_suggestion: parsed.data.id, p_expected: parsed.data.expected, p_status: parsed.data.status,
    });
    if (result.error?.code === "40001") {
      const latest = await db.from("quote_suggestions").select("status")
        .eq("company_id", context.companyId).eq("id", parsed.data.id).maybeSingle();
      const current = quotationSuggestionStatus.safeParse(latest.data?.status);
      return {
        success: false as const,
        error: "The suggestion status changed. Review the saved status before trying again.",
        currentStatus: current.success ? current.data : undefined,
      };
    }
    if (result.error) throw result.error;
    return { success: true as const, status: quotationSuggestionStatus.parse(result.data) };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not confirm the suggestion status. Try again.") };
  }
}

export async function saveWhatsAppRecordAction(input: unknown) {
  try {
    const context = await getSessionContext();
    const parsed = whatsappRecordSchema.safeParse(input);
    if (!parsed.success) return { success: false as const, error: parsed.error.issues[0]?.message ?? "Check the WhatsApp record." };
    const { kind, requestId, payload } = parsed.data;
    if (context.dealerId || !["owner", "admin", "sales_manager", "sales"].includes(context.role)
      || (kind !== "log" && context.role === "sales")) {
      return { success: false as const, error: "You do not have permission to save this WhatsApp record." };
    }
    const db = await createClient();
    const result = await db.rpc("save_whatsapp_record", { p_request: requestId, p_kind: kind, p_payload: payload });
    if (result.error) throw result.error;
    return { success: true as const, id: z.string().guid().parse(result.data) };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not confirm the WhatsApp record. Retry the same details.") };
  }
}

export async function saveReportConfigurationAction(input: unknown) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin", "sales_manager", "accounts"].includes(context.role)) {
      return { success: false as const, error: "You do not have permission to save reports." };
    }
    const parsed = saveReportConfigurationSchema.safeParse(input);
    if (!parsed.success) return { success: false as const, error: parsed.error.issues[0]?.message ?? "Check the report configuration." };
    const db = await createClient();
    const result = await db.rpc("save_report_configuration", { p_request: parsed.data.requestId, p_payload: parsed.data.report });
    if (result.error) throw result.error;
    return { success: true as const, data: savedReportResult.parse(result.data) };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not confirm the saved report. Retry the same details.") };
  }
}
