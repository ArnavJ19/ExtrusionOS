"use server";

import { z } from "zod";
import { can } from "@/lib/auth/permissions";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { HEAT_OPERATORS, hasFoundryRole, instrumentKinds } from "@/lib/foundry/workstream";

const id = z.string().guid();
const kg = z.number().finite().min(0).max(1000000000);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const instant = z.string().datetime({ offset: true });
const note = z.string().trim().max(1000);
const ref = z.string().trim().min(2).max(160);
const stage = z.enum(["melting", "extrusion", "finishing", "dispatch", "plant"]);
const sampleStage = z.enum(["melt", "cast", "retest"]);
const assay = z.record(z.string(), z.number().min(0).max(100));

const commands = {
  foundry_charge_sheet: z.object({
    p_heat: id, p_lines: z.array(z.object({
      kind: z.enum(["scrap", "external"]), lot_id: id, kg: kg.positive(), reference: ref.max(100), reading_id: id.nullable()
    })).min(1).max(500), p_request: id.optional(), p_fingerprint: z.string().length(64).optional()
  }),
  draft_foundry_alloy_spec: z.object({
    p_alloy: z.string().trim().min(1).max(40), p_standard: ref.max(160),
    p_limits: z.record(z.string(), z.object({ min: z.number(), max: z.number(), review_band: z.number() }))
  }),
  approve_foundry_alloy_spec: z.object({ p_spec: id }),
  record_foundry_lot_assay: z.object({ p_kind: z.enum(["scrap", "external"]), p_lot: id, p_assay: assay, p_reference: ref.max(120) }),
  record_foundry_sample: z.object({
    p_heat: id, p_spec: id, p_stage: sampleStage, p_composition: assay, p_reference: note.max(160), p_notes: note, p_file: z.boolean()
  }),
  record_instrument_foundry_sample: z.object({ p_heat: id, p_spec: id, p_stage: sampleStage, p_event: id, p_notes: note }),
  review_foundry_sample: z.object({ p_test: id, p_concession: note.nullable() }),
  record_measured_foundry_cast: z.object({
    p_heat: id, p_good: z.number().int().nonnegative(), p_good_kg: kg, p_reject_kg: kg, p_dross: kg, p_loss: kg, p_reason: note, p_reference: ref
  }),
  review_foundry_cast_loss: z.object({ p_heat: id, p_loss: kg, p_reason: note.min(12).max(500) }),
  log_foundry_treatment: z.object({
    p_heat: id, p_step: z.enum(["degassing", "fluxing", "grain_refiner", "holding", "casting"]), p_value: kg.positive(), p_reference: ref
  }),
  load_foundry_homogenising: z.object({ p_heat: id, p_recipe: id, p_machine: id, p_time: instant, p_reference: ref }),
  observe_foundry_homogenising: z.object({ p_run: id, p_time: instant, p_temp: kg, p_reference: ref }),
  close_foundry_homogenising: z.object({ p_run: id, p_action: z.enum(["end", "release", "reject"]), p_time: instant.nullable(), p_note: note }),
  record_scrap_bin_count: z.object({ p_lot: id, p_label: ref.max(80), p_kg: kg, p_reference: ref.max(80) }),
  record_instrument_scrap_count: z.object({ p_lot: id, p_label: ref.max(80), p_event: id }),
  send_foundry_dross: z.object({ p_lot: id, p_request: id, p_kg: kg.positive(), p_challan: ref }),
  record_indexed_scrap_offer: z.object({
    p_grade: id, p_buyer: id, p_kg: kg.positive(), p_valid: date, p_adjustment: z.number().finite(), p_note: note.max(300)
  }),
  record_scrap_sale_tcs: z.object({ p_sale: id, p_amount: kg, p_reference: ref }),
  weigh_scrap_sale_from_lot: z.object({
    p_sale: id, p_lot: id, p_gross: kg.positive(), p_tare: kg,
    p_slip: z.string().trim().min(1).max(80), p_vehicle: z.string().trim().max(20)
  }),
  approve_metal_balance_tolerance: z.object({ p_stage: stage, p_kg: kg, p_percent: z.number().min(0).max(100), p_reference: ref }),
  record_metal_count_sheet: z.object({ p_day: date, p_kg: z.array(kg).length(7), p_reference: ref }),
  approve_metal_count_sheet: z.object({ p_sheet: id }),
  review_metal_statement: z.object({ p_from: date, p_to: date }),
  record_metal_finishing_change: z.object({ p_finishing: id, p_gain: z.number().finite(), p_reason: note }),
  configure_foundry_instrument: z.object({
    p_code: z.string().regex(/^[A-Za-z0-9_-]{2,40}$/), p_label: ref.max(80),
    p_kind: z.enum(Object.keys(instrumentKinds) as [keyof typeof instrumentKinds, ...(keyof typeof instrumentKinds)[]]),
    p_machine: id.nullable(), p_calibration: date.nullable()
  }),
  disable_foundry_instrument: z.object({ p_device: id })
};

export async function runFoundryCommand(command: keyof typeof commands, input: unknown) {
  if (!Object.hasOwn(commands, command)) return { ok: false as const, error: "Unknown foundry action." };
  const valid = commands[command].safeParse(input);
  if (!valid.success) return { ok: false as const, error: valid.error.issues.map(issue => issue.message).join(". ") };
  await getSessionContext();
  const { data, error } = await (await createClient()).rpc(command, valid.data);
  if (error) return { ok: false as const, error: error.code === "23505" ? "This evidence has already been recorded." : error.message };
  return { ok: true as const, data };
}

export async function changeFoundryHeatStatus(heat: string, status: "cast" | "ready") {
  const context = await getSessionContext();
  if (!id.safeParse(heat).success || !["cast", "ready"].includes(status)
    || !hasFoundryRole(context.role, HEAT_OPERATORS) || !can(context.role, "update", "foundry")) {
    return { ok: false as const, error: "Your role cannot advance this heat." };
  }
  const db = await createClient();
  const { data, error } = await db.from("foundry_batches").select("id,updated_at")
    .eq("company_id", context.companyId).eq("id", heat)
    .in("status", status === "cast" ? ["melting"] : ["cast", "homogenizing"]).maybeSingle();
  if (error || !data?.updated_at) return { ok: false as const, error: error?.message ?? "The heat has already moved to a different stage." };
  const saved = await db.rpc("save_foundry_record", {
    p_kind: "heat", p_request: crypto.randomUUID(), p_id: data.id,
    p_expected_updated_at: data.updated_at, p_record: { status },
  });
  if (saved.error || !saved.data) return { ok: false as const, error: saved.error?.message ?? "Could not advance the heat." };
  return { ok: true as const, data: { id: saved.data } };
}

export async function findFoundryChargeLots(query: string) {
  const context = await getSessionContext();
  if (typeof query !== "string" || query.length > 80 || !hasFoundryRole(context.role, HEAT_OPERATORS)) {
    return { ok: false as const, error: "Search by a lot number." };
  }
  const phrase = query.trim().replace(/[%_\\]/g, "\\$&");
  const db = await createClient();
  const [scrap, external] = await Promise.all([
    db.from("foundry_aluminium_scrap").select("id,scrap_number,alloy,available_weight_kg,bin_label")
      .eq("company_id", context.companyId).in("status", ["available", "reserved"])
      .gt("available_weight_kg", 0).ilike("scrap_number", `%${phrase}%`).order("scrap_number").limit(30),
    db.from("foundry_external_aluminium_sources").select("id,source_number,alloy,available_weight_kg,item_type")
      .eq("company_id", context.companyId).in("status", ["available", "reserved"])
      .gt("available_weight_kg", 0).ilike("source_number", `%${phrase}%`).order("source_number").limit(30)
  ]);
  if (scrap.error || external.error) return { ok: false as const, error: "Could not read available charge lots." };
  return { ok: true as const, data: [
    ...(scrap.data ?? []).map(l => ({ id: l.id as string, kind: "scrap" as const,
      label: [l.scrap_number, l.bin_label, l.alloy].filter(Boolean).join(" | "), available: Number(l.available_weight_kg) })),
    ...(external.data ?? []).map(l => ({ id: l.id as string, kind: "external" as const,
      label: [l.source_number, l.alloy, String(l.item_type ?? "").replaceAll("_", " ")].filter(Boolean).join(" | "), available: Number(l.available_weight_kg) }))
  ] };
}
