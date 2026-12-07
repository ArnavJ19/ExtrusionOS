"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { alloySpecDraftSchema, approvedAlloySpecSchema } from "@/lib/quality/alloy-specifications";
import { getApprovedAlloySpecification, invalidateMasterPicker } from "@/lib/data/master-pickers";

const id = z.string().guid();
const reason = z.string().trim().min(10).max(2000);
const responseContracts: Record<string, z.ZodType> = {
  manage_staff_access: z.union([z.object({ id, unchanged: z.literal(true) }), z.object({ id, role: z.string(), is_active: z.boolean(), status: z.enum(["active", "invited", "deactivated"]) })]),
  create_alloy_specification: id, approve_alloy_specification: id, record_approved_foundry_chemistry: id,
  data_center_command: z.object({ ok: z.literal(true) }), record_software_release: id
};
async function command(rpc: string, args: Record<string, unknown>, paths: string[]) {
  const db = await createClient();
  const result = await db.rpc(rpc, args);
  if (result.error) return { success: false as const, error: getErrorMessage(result.error, "The change could not be completed") };
  const parsed = responseContracts[rpc]?.safeParse(result.data);
  if (!parsed?.success) return { success: false as const, error: "The database returned an unexpected response. Reload and check the record before retrying." };
  for (const path of paths) revalidatePath(path);
  return { success: true as const, data: parsed.data };
}

export async function manageStaffAccessAction(input: unknown) {
  const context = await getSessionContext();
  if (!["owner", "admin"].includes(context.role)) return { success: false as const, error: "Only an owner or admin can manage access" };
  const parsed = z.object({ user_id: id, action: z.enum(["deactivate", "reactivate", "change_role"]), role: z.string().max(40).nullable(), reason }).safeParse(input);
  if (!parsed.success) return { success: false as const, error: parsed.error.issues[0].message };
  return command("manage_staff_access", { p_user_id: parsed.data.user_id, p_action: parsed.data.action, p_role: parsed.data.role, p_reason: parsed.data.reason }, ["/settings/access"]);
}

export async function createAlloySpecificationAction(input: unknown) {
  const context = await getSessionContext();
  if (!["owner", "admin", "quality"].includes(context.role)) return { success: false as const, error: "Only quality, owner or admin can draft a specification" };
  const parsed = alloySpecDraftSchema.safeParse(input);
  if (!parsed.success) return { success: false as const, error: parsed.error.issues[0].message };
  return command("create_alloy_specification", { p_alloy: parsed.data.alloy, p_source_reference: parsed.data.source_reference,
    p_limits: Object.fromEntries(parsed.data.elements.map(({ element, min, max }) => [element, { min, max }])) }, ["/quality/alloy-specifications/database"]);
}

export async function approveAlloySpecificationAction(specificationId: string) {
  const context = await getSessionContext();
  if (!["owner", "quality"].includes(context.role)) return { success: false as const, error: "Only quality or an owner can approve a specification" };
  const parsed = id.safeParse(specificationId);
  if (!parsed.success) return { success: false as const, error: "Invalid specification" };
  const result = await command("approve_alloy_specification", { p_id: parsed.data }, ["/quality/alloy-specifications/database", `/quality/alloy-specifications/${parsed.data}`]);
  if (result.success) invalidateMasterPicker(context.companyId, "alloys");
  return result;
}

export async function getApprovedAlloySpecificationAction(alloy: string) {
  const context = await getSessionContext();
  if (!["owner", "admin", "quality", "factory_manager", "production_manager", "production", "inventory_manager"].includes(context.role)) {
    return { success: false as const, error: "Permission denied to view alloy specifications" };
  }
  if (typeof alloy !== "string" || alloy.trim().length > 80) return { success: false as const, error: "Invalid alloy" };
  const result = await getApprovedAlloySpecification(await createClient(), context, alloy.trim().toUpperCase());
  if (result.error) return { success: false as const, error: result.error };
  if (!result.data) return { success: true as const, specification: null };
  const parsed = approvedAlloySpecSchema.safeParse(result.data);
  if (!parsed.success) return { success: false as const, error: "The approved specification could not be verified. Reload it or ask quality to check the saved limits." };
  return { success: true as const, specification: parsed.data };
}

export async function recordApprovedChemistryAction(input: unknown) {
  const context = await getSessionContext();
  if (!["owner", "admin", "quality", "factory_manager", "production_manager"].includes(context.role)) return { success: false as const, error: "Permission denied to record chemistry" };
  const parsed = z.object({ batch_id: id, specification_id: id, request_id: id, sample_stage: z.enum(["melt", "cast", "retest"]),
    composition: z.record(z.string(), z.number().finite().min(0).max(100)), reference: z.string().trim().max(200), notes: z.string().trim().max(2000) }).safeParse(input);
  if (!parsed.success) return { success: false as const, error: parsed.error.issues[0].message };
  const p = parsed.data;
  return command("record_approved_foundry_chemistry", { p_batch_id: p.batch_id, p_specification_id: p.specification_id, p_request_id: p.request_id,
    p_sample_stage: p.sample_stage, p_composition: p.composition, p_reference: p.reference || null, p_notes: p.notes || null }, [`/foundry/${p.batch_id}`]);
}

export async function dataCenterAction(input: unknown) {
  const context = await getSessionContext();
  if (!["owner", "admin"].includes(context.role)) return { success: false as const, error: "Permission denied to manage company data" };
  const parsed = z.discriminatedUnion("command", [
    z.object({ command: z.literal("retention"), soft_delete_retention_days: z.number().int().min(1).max(36500), export_retention_days: z.number().int().min(1).max(36500), audit_log_retention_days: z.number().int().min(1).max(36500) }),
    z.object({ command: z.literal("restore"), table: z.enum(["customers", "aluminium_profiles", "dies", "quotes", "orders", "invoices", "documents"]), id })
  ]).safeParse(input);
  if (!parsed.success) return { success: false as const, error: parsed.error.issues[0].message };
  const result = await command("data_center_command", { p_command: parsed.data.command, p_payload: parsed.data }, ["/settings/data"]);
  if (result.success && parsed.data.command === "restore") {
    if (parsed.data.table === "customers") invalidateMasterPicker(context.companyId, "customers");
    if (parsed.data.table === "aluminium_profiles") invalidateMasterPicker(context.companyId, "profiles");
  }
  return result;
}

export async function recordSoftwareReleaseAction(input: unknown) {
  const context = await getSessionContext();
  if (context.role !== "owner") return { success: false as const, error: "Only an owner can approve release evidence" };
  const parsed = z.object({ commit: z.string().regex(/^[0-9a-f]{40}$/), deployment: z.string().min(3).max(200), migration: z.string().regex(/^\d{14}$/), note: reason }).safeParse(input);
  if (!parsed.success) return { success: false as const, error: parsed.error.issues[0].message };
  const commit = process.env.VERCEL_GIT_COMMIT_SHA;
  const deployment = process.env.VERCEL_DEPLOYMENT_ID;
  if (!commit || !deployment || parsed.data.commit !== commit || parsed.data.deployment !== deployment) {
    return { success: false as const, error: "Runtime build identity is unavailable or changed. Reload the deployed About page before approval." };
  }
  return command("record_software_release", { p_commit: commit, p_deployment: deployment, p_expected_migration: parsed.data.migration, p_note: parsed.data.note }, ["/settings/about"]);
}
