"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { tracePath } from "@/lib/quality/workstream";

export type QualityMutationState = { error?: string; success?: string; href?: string };
const uuid = z.string().guid();
const date = z.string().date();
const nonnegative = z.coerce.number().finite().min(0).max(9_999_999_999);
const text = z.string().trim();

export async function qualityWorkstreamAction(_: QualityMutationState, form: FormData): Promise<QualityMutationState> {
  try {
    const context = await getSessionContext();
    if (context.dealerId) return { error: "This quality action is available to factory staff." };
    const db = await createClient();
    const op = String(form.get("operation") ?? "");
    const input = Object.fromEntries(form);
    switch (op) {
      case "recall.close": {
        const p = z.object({ id: uuid, evidence: text.min(10).max(2000) }).parse(input);
        const { error } = await db.rpc("close_quality_recall", { p_id: p.id, p_note: p.evidence });
        if (error) throw error;
        break;
      }
      case "custody.policy": {
        const p = z.object({ days: z.coerce.number().int().min(1).max(2000), warning: z.coerce.number().int().min(1), evidence: text.min(8).max(240) }).parse(input);
        const { error } = await db.rpc("set_finishing_return_policy", { p_days: p.days, p_warning: p.warning, p_evidence: p.evidence });
        if (error) throw error;
        break;
      }
      case "shade.photo": {
        const p = z.object({ id: uuid, photo: uuid, finishing: uuid }).parse(input);
        const { error } = await db.rpc("attach_finishing_shade_photo", { p_shade: p.id, p_document: p.photo });
        if (error) throw error;
        revalidatePath(`/production/finishing/${p.finishing}`);
        break;
      }
      case "plan.specification": {
        const p = z.object({ id: uuid, standard: text.min(3).max(120), temper: text.min(1).max(40), surface: text.min(1).max(80) }).parse(input);
        const { error } = await db.rpc("set_quality_plan_specification", {
          p_id: p.id, p_standard: p.standard, p_temper: p.temper, p_surface: p.surface,
        });
        if (error) throw error;
        revalidatePath(`/quality/plans/${p.id}`);
        break;
      }
      case "complaint.log": {
        const p = z.object({ invoice: uuid, bundle: uuid, request: uuid, evidence: text.min(10).max(1000) }).parse(input);
        const result = await db.rpc("log_quality_bundle_complaint", { p_request: p.request, p_invoice: p.invoice, p_bundle: p.bundle, p_summary: p.evidence });
        if (result.error) throw result.error;
        if (!result.data) return { error: "The complaint could not be recorded." };
        revalidatePath("/quality/ncrs");
        return { success: "Complaint and NCR recorded.", href: `/quality/ncrs/${result.data}` };
      }
      case "case.contain":
      case "case.plan":
      case "case.effectiveness":
      case "case.link": {
        const id = uuid.parse(input.id);
        const command = op.slice("case.".length);
        const payload = command === "plan"
          ? z.object({ cause: text.min(5).max(2000), action: text.min(5).max(2000), cost: nonnegative, check_on: date }).parse(input)
          : command === "effectiveness" ? z.object({ evidence: text.min(8).max(1000) }).parse(input)
          : command === "link" ? z.object({ return_id: uuid.or(z.literal("")), credit_id: uuid.or(z.literal("")) }).parse(input) : {};
        const { error } = await db.rpc("quality_case_command", { p_command: command, p_id: id, p: payload });
        if (error) throw error;
        revalidatePath(`/quality/ncrs/${id}`);
        break;
      }
      case "rework.open":
      case "rework.record":
      case "rework.release": {
        const command = op.slice("rework.".length);
        const ncr = uuid.parse(input.ncr);
        const id = command === "open" ? randomUUID() : uuid.parse(input.id);
        const evidence = text.min(8).max(1000).parse(input.evidence);
        const payload = command === "open"
          ? { ...z.object({ inspection: uuid, method: z.enum(["re_age", "re_finish", "re_cut", "other"]) }).parse(input), ncr, evidence }
          : command === "record"
            ? { ...z.object({ good: nonnegative, rejected: nonnegative, loss: nonnegative, cost: nonnegative }).parse(input), evidence }
            : { evidence, passed: input.passed === "yes", readings: { ...readingPayload(form),
              ...z.object({ hardness_webster: text.max(20), weight_per_meter_actual: text.max(20) }).parse(input) } };
        const { error } = await db.rpc("quality_rework_command", { p_command: command, p_id: id, p: payload });
        if (error) throw error;
        revalidatePath(`/quality/ncrs/${ncr}`);
        break;
      }
      case "sample.retest": {
        const p = z.object({ id: uuid, evidence: text.min(8).max(1000) }).parse(input);
        const { error } = await db.rpc("record_quality_sample_retest", { p_id: p.id, p_report: p.evidence, p_readings: readingPayload(form) });
        if (error) throw error;
        revalidatePath(`/quality/samples/${p.id}`);
        break;
      }
      case "production.plan":
      case "production.measure": {
        const p = z.object({ id: uuid, expected: text.min(10).max(70) }).parse(input);
        const command = op === "production.plan" ? "plan" : "measure";
        const ids = Object.keys(input).flatMap(key => key.startsWith("kg:") && uuid.safeParse(key.slice(3)).success ? [key.slice(3)] : []);
        const lines = ids.filter(id => command === "measure" || String(input[`kg:${id}`]).trim() !== "").map(id => ({
          id, kg: nonnegative.parse(input[`kg:${id}`]),
          ...(command === "measure" ? { pieces: nonnegative.int().parse(input[`pieces:${id}`]), metres: nonnegative.parse(input[`metres:${id}`]) } : {}),
        }));
        const { error } = await db.rpc("production_job_line_command", { p_command: command, p_job: p.id, p_expected: p.expected, p_lines: lines });
        if (error) throw error;
        revalidatePath(`/production/${p.id}`);
        revalidatePath(`/production/${p.id}/lines`);
        break;
      }
      default:
        return { error: "Choose a quality action." };
    }
    revalidatePath(tracePath);
    return { success: "Saved." };
  } catch (error) {
    return { error: error instanceof z.ZodError ? "Check the required fields and enter valid quantities." : getErrorMessage(error, "Could not save the quality record.") };
  }
}

function readingPayload(form: FormData) {
  return Object.fromEntries([...form].flatMap(([key, value]) =>
    key.startsWith("item:") && uuid.safeParse(key.slice(5)).success && typeof value === "string" ? [[key.slice(5), value]] : []));
}
