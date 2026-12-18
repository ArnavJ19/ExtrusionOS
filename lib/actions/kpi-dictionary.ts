"use server";

import { getSessionContext } from "@/lib/auth";
import { canUseKpiDictionary } from "@/lib/kpi/dictionary";
import { kpiPeriodSchema, kpiValuesSchema, type KpiValues } from "@/lib/kpi/values";
import { logEvent } from "@/lib/observability/log";
import { createClient } from "@/lib/supabase/server";

type Result = { success: true; data: KpiValues } | { success: false; error: string };

// Phase 18 (§53): this period's value of every KPI the signed-in role may read, from public.kpi_command. The company
// and role come from the session; the database applies the department and money rules again.
export async function kpiDictionaryValuesAction(input: unknown): Promise<Result> {
  const context = await getSessionContext();
  if (context.dealerId || !canUseKpiDictionary(context.role)) return { success: false, error: "Your role has no KPI departments." };
  const period = kpiPeriodSchema.safeParse(input);
  if (!period.success) return { success: false, error: period.error.issues[0]?.message ?? "Choose a valid period." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("kpi_command", { p_command: "values", p_payload: period.data });
  if (error) {
    const code = (error as { code?: string }).code;
    if (code === "PGRST202" || code === "42883") return { success: false, error: "KPI values need the database upgrade 20261216400000 to be applied first." };
    if (code === "22023") return { success: false, error: error.message.replace(/^KPI: /, "") };
    if (code === "42501") return { success: false, error: "Your role has no KPI departments." };
    logEvent("error", "kpi.values_failed", { code });
    return { success: false, error: "KPI values could not be read. Retry in a moment." };
  }
  const parsed = kpiValuesSchema.safeParse(data);
  if (!parsed.success) {
    logEvent("error", "kpi.values_shape", { issue: parsed.error.issues[0]?.path.join(".") });
    return { success: false, error: "The KPI source returned an unexpected shape. Refresh before relying on these figures." };
  }
  return { success: true, data: parsed.data };
}
