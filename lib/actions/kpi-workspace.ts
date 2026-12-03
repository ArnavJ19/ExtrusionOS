"use server";

import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { canUseKpiWorkspace, kpiRequestSchema, verifyKpiSnapshot } from "@/lib/analytics/kpi-workspace";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";

export async function getKpiWorkspaceAction(input: unknown) {
  const context = await getSessionContext();
  if (context.dealerId || !canUseKpiWorkspace(context.role)) return { success: false as const, error: "This account cannot access management KPI dashboards." };
  const request = kpiRequestSchema.safeParse(input);
  if (!request.success) return { success: false as const, error: request.error.issues[0]?.message ?? "Check the reporting period." };
  const now = new Date();
  if (request.data.through > getBusinessDateBoundaries(now).today) return { success: false as const, error: "Choose a reporting period through today." };
  try {
    const result = await (await createClient()).rpc("get_kpi_workspace", { p_from: request.data.from, p_through: request.data.through });
    if (result.error) return { success: false as const, error: "KPI data could not be loaded. Retry after the reporting source is available." };
    const snapshot = verifyKpiSnapshot(result.data, context.companyId, context.role, request.data, new Date());
    if (!snapshot) return { success: false as const, error: "The reporting source returned incomplete or outdated KPI evidence. Refresh before making a decision." };
    return { success: true as const, data: snapshot };
  } catch {
    return { success: false as const, error: "KPI data could not be confirmed. Retry the reporting request." };
  }
}
