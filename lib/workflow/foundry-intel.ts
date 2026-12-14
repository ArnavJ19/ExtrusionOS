import { z } from "zod";

/** Phase 6 foundry intelligence: heat costing, cost standards, charge materials and element recoveries. */
const uuid = z.string().guid();
const money = z.coerce.number().min(0).max(100000);
const ref = z.string().trim().min(2).max(160);
const day = z.iso.date();
export const CONVERSION_KEYS = ["energy", "fuel", "consumables", "labour", "casting", "homogenizing", "other"] as const;
export const CONVERSION_LABEL: Record<(typeof CONVERSION_KEYS)[number], string> = {
  energy: "Energy", fuel: "Fuel", consumables: "Consumables (flux, filters)", labour: "Labour", casting: "Casting", homogenizing: "Homogenising", other: "Other",
};
export const MATERIAL_KIND_LABEL = { primary_aluminium: "Primary aluminium", master_alloy: "Master alloy", alloying_metal: "Alloying metal" } as const;

const part = z.object({ amount: z.coerce.number().min(0).max(100000000), reference: ref }).strict();
const conversion = z.object({ energy: part.optional(), fuel: part.optional(), consumables: part.optional(), labour: part.optional(),
  casting: part.optional(), homogenizing: part.optional(), other: part.optional() }).strict();
const costInput = { heat_id: uuid, conversion: conversion.optional(), dross_credit_per_kg: money.optional(),
  additions: z.array(z.object({ material_id: uuid, kg: z.coerce.number().positive().max(100000) })).max(30).optional() };
const composition = z.record(z.string().regex(/^[A-Z][a-z]?$/, "Use element symbols such as Mg or Si"), z.coerce.number().min(0).max(100))
  .refine((c) => Object.keys(c).length > 0, "Enter at least one element")
  .refine((c) => Object.values(c).reduce((s, v) => s + v, 0) <= 100.5, "Element percentages must total no more than 100");

export const foundryIntelCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("cost.list") }).strict(),
  z.object({ command: z.literal("setup.list") }).strict(),
  z.object({ command: z.literal("cost.preview"), ...costInput }).strict(),
  z.object({ command: z.literal("cost.finalize"), ...costInput }).strict(),
  z.object({ command: z.literal("lot.value"), lot_id: uuid, value_per_kg: money, reference: ref }).strict(),
  z.object({ command: z.literal("standard.propose"), alloy: z.string().trim().min(2).max(40), effective_from: day, metal_per_kg: money,
    additions_per_kg: money, conversion_per_kg: money, credits_per_kg: money, basis: z.string().trim().min(5).max(500) }).strict()
    .refine((s) => s.metal_per_kg + s.additions_per_kg + s.conversion_per_kg - s.credits_per_kg > 0, "The standard must come to more than zero per kg"),
  z.object({ command: z.literal("standard.approve"), id: uuid }).strict(),
  z.object({ command: z.literal("standard.reject"), id: uuid }).strict(),
  z.object({ command: z.literal("material.save"), id: uuid.optional(), name: z.string().trim().min(2).max(80),
    kind: z.enum(["primary_aluminium", "master_alloy", "alloying_metal"]), composition, certificate_reference: z.string().trim().min(2).max(120),
    active: z.boolean().optional() }).strict(),
  z.object({ command: z.literal("material.price"), material_id: uuid, cost_per_kg: z.coerce.number().positive().max(100000), effective_from: day, reference: z.string().trim().min(2).max(120) }).strict(),
  z.object({ command: z.literal("recovery.set"), element: z.string().regex(/^[A-Z][a-z]?$/, "Use an element symbol such as Mg"),
    recovery_percent: z.coerce.number().gt(0).max(100), assay_uncertainty_percent: z.coerce.number().min(0).max(5), source_reference: ref }).strict(),
]);
export type FoundryIntelCommand = z.infer<typeof foundryIntelCommandSchema>;
export const READ_COMMANDS = new Set(["cost.list", "setup.list", "cost.preview"]);

const n = z.coerce.number();
const nn = n.nullable();
export const heatCostSheetSchema = z.object({
  heat_id: z.string(), heat_number: z.string().nullable(), alloy: z.string().nullable(), production_date: z.string().nullable(),
  charged_kg: nn, additions_kg: n, accepted_kg: nn, reject_kg: nn, dross_kg: nn, irrecoverable_kg: nn,
  metal_cost: nn, additions_cost: nn, conversion_cost: nn, melt_value_per_kg: nn, reject_credit: nn, dross_credit_per_kg: nn,
  dross_credit: nn, irrecoverable_value: nn, net_cost: nn, actual_per_kg: nn,
  standard: z.object({ id: z.string(), effective_from: z.string(), metal_per_kg: n, additions_per_kg: n, conversion_per_kg: n, credits_per_kg: n, total_per_kg: n }).nullable(),
  variance: z.object({ metal_per_kg: n, additions_per_kg: n, conversion_per_kg: n, credits_per_kg: n, total_per_kg: n, total: n }).nullable(),
  lines: z.array(z.object({ label: z.string(), kind: z.string(), lot_id: z.string(), kg: n, value_per_kg: nn, basis: z.string() })),
  additions: z.array(z.object({ material_id: z.string(), name: z.string(), kg: n, cost_per_kg: nn })),
  conversion: z.array(z.object({ component: z.string(), amount: n, reference: z.string() })),
  missing: z.array(z.string()), warnings: z.array(z.string()), finalizable: z.boolean(),
});
export type HeatCostSheet = z.infer<typeof heatCostSheetSchema>;
export const costPreviewSchema = z.object({ final: z.boolean(), sheet: heatCostSheetSchema });

export const costListSchema = z.object({
  costed: z.array(z.object({ heat_id: z.string(), heat_number: z.string().nullable(), alloy: z.string(), accepted_kg: n, actual_per_kg: n,
    standard_per_kg: nn, variance_per_kg: nn, finalized_at: z.string() })),
  awaiting: z.array(z.object({ heat_id: z.string(), heat_number: z.string().nullable(), alloy: z.string().nullable(), production_date: z.string().nullable(), status: z.string() })),
  standards: z.array(z.object({ id: z.string(), alloy: z.string(), effective_from: z.string(), metal_per_kg: n, additions_per_kg: n, conversion_per_kg: n,
    credits_per_kg: n, basis: z.string(), status: z.enum(["proposed", "approved", "rejected"]), proposed_by_me: z.boolean(), proposed_at: z.string() })),
});
export type CostList = z.infer<typeof costListSchema>;

export const setupListSchema = z.object({
  can_manage_metallurgy: z.boolean(), can_see_cost: z.boolean(),
  materials: z.array(z.object({ id: z.string(), name: z.string(), kind: z.enum(["primary_aluminium", "master_alloy", "alloying_metal"]),
    composition: z.record(z.string(), n), certificate_reference: z.string(), active: z.boolean(), cost_per_kg: nn })),
  recoveries: z.array(z.object({ element: z.string(), recovery_percent: n, assay_uncertainty_percent: n, source_reference: z.string(), set_at: z.string() })),
});
export type SetupList = z.infer<typeof setupListSchema>;

/** Parses "Mg 0.5, Si 0.4" or "Mg=0.5; Si=0.4" into a composition. Returns null when any part is unreadable. */
export function parseComposition(text: string): Record<string, number> | null {
  const parts = text.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const out: Record<string, number> = {};
  for (const part of parts) {
    const m = part.match(/^([A-Z][a-z]?)\s*[:=\s]\s*(\d+(?:\.\d+)?)\s*%?$/);
    if (!m || m[1] in out) return null;
    out[m[1]] = Number(m[2]);
  }
  return out;
}
