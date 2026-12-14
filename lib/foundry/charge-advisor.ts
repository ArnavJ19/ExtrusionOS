import { z } from "zod";
import { roundHalfUp } from "../calculations/pcda/rounding.ts";
import { solveLinearProgram, type LpRow } from "./linear-program.ts";

/**
 * Charge-mix advisor (§18). Finds a charge that keeps the predicted melt inside the approved alloy limits,
 * narrowed by the recorded assay uncertainty, and compares the cheapest plan with the plan that uses the most
 * scrap. It is a recommendation: chemistry tests and quality release still decide the heat.
 */

const num = z.coerce.number();
const composition = z.record(z.string(), num);
export const advisorInputsSchema = z.object({
  alloy: z.string(),
  can_see_cost: z.boolean(),
  specification: z.object({ revision: num, limits: z.record(z.string(), z.object({ min: num, max: num, review_band: num.optional() })), reference: z.string().nullable() }).nullable(),
  lots: z.array(z.object({
    kind: z.enum(["scrap", "external"]), lot_id: z.string(), label: z.string(), alloy: z.string().nullable(),
    available_kg: num, category: z.string().nullable(), quality: z.string().nullable(),
    composition: composition.nullable(), cost_per_kg: num.nullable(),
  })),
  materials: z.array(z.object({ id: z.string(), name: z.string(), kind: z.enum(["primary_aluminium", "master_alloy", "alloying_metal"]), composition, cost_per_kg: num.nullable() })),
  recoveries: z.record(z.string(), z.object({ recovery_percent: num, assay_uncertainty_percent: num })),
  melt_loss: z.object({ heats: num, mean_percent: num.nullable() }).nullable(),
});
export type AdvisorInputs = z.infer<typeof advisorInputsSchema>;

export const adviceRequestSchema = z.object({
  alloy: z.string().trim().min(2).max(40),
  charge_kg: z.coerce.number().positive().max(200000),
  melt_loss_percent: z.coerce.number().min(0).max(20).optional(),
  max_scrap_share_percent: z.coerce.number().min(0).max(100).optional(),
  excluded: z.array(z.string()).max(200).default([]),
}).strict();
export type AdviceRequest = z.infer<typeof adviceRequestSchema>;

type Candidate = { key: string; kind: "scrap" | "external" | "material"; label: string; cap: number; comp: Record<string, number>; cost: number | null };
export type PlanLine = { key: string; kind: Candidate["kind"]; label: string; kg: number };
export type PredictedElement = { element: string; predicted: number; min: number; max: number; target_min: number; target_max: number };
export type Plan = { objective: "lowest_cost" | "most_scrap"; feasible: boolean; reason?: string; lines: PlanLine[]; predicted: PredictedElement[];
  scrap_kg: number; purchased_kg: number; total_cost: number | null; cost_per_kg: number | null };
export type Advice = { ready: boolean; notices: string[]; excluded: { label: string; reason: string }[]; melt_loss_percent: number;
  melt_loss_basis: string; plans: Plan[]; can_see_cost: boolean };

const round = (v: number, d: number) => roundHalfUp(v, d);
const kg = (v: number) => roundHalfUp(v, 3);

export function adviseCharge(inputs: AdvisorInputs, request: AdviceRequest): Advice {
  const notices = ["This is a recommendation. Spectro tests on the melt and quality release decide whether the heat is accepted."];
  const excluded: Advice["excluded"] = [];
  const empty = (reason: string): Advice => ({ ready: false, notices: [reason, ...notices], excluded, melt_loss_percent: 0, melt_loss_basis: "", plans: [], can_see_cost: inputs.can_see_cost });
  if (!inputs.specification) return empty(`No approved specification for ${inputs.alloy}. Approve one on Alloy specifications first.`);

  const elements = Object.keys(inputs.specification.limits).filter((e) => e !== "OthersTotal" && e !== "Al");
  if (inputs.specification.limits.OthersTotal) notices.push("Other elements in total are not predicted; the spectro test checks them.");
  if (inputs.specification.limits.Al) notices.push("Aluminium is treated as the remainder and is not predicted.");

  let lossPercent: number, lossBasis: string;
  if (request.melt_loss_percent !== undefined) { lossPercent = request.melt_loss_percent; lossBasis = "entered for this plan"; }
  else if (inputs.melt_loss?.mean_percent != null && inputs.melt_loss.heats > 0) { lossPercent = Math.max(0, inputs.melt_loss.mean_percent); lossBasis = `average of the last ${inputs.melt_loss.heats} weighed heats of this alloy`; }
  else { lossPercent = 0; lossBasis = "no weighed heats of this alloy yet; enter an expected melt loss"; notices.push("Melt loss is unknown, so the prediction assumes none. Enter the expected loss for a better prediction."); }

  const missingRecovery = elements.filter((e) => !inputs.recoveries[e]);
  if (missingRecovery.length) notices.push(`No recorded recovery or assay uncertainty for ${missingRecovery.join(", ")}: full recovery is assumed and the limits are not narrowed, so the prediction for these may be optimistic.`);

  const candidates: Candidate[] = [];
  const skip = new Set(request.excluded);
  for (const lot of inputs.lots) {
    if (skip.has(lot.lot_id)) { excluded.push({ label: lot.label, reason: "excluded by you" }); continue; }
    if (!lot.composition) { excluded.push({ label: lot.label, reason: "no assay on record" }); continue; }
    const gaps = elements.filter((e) => lot.composition![e] === undefined);
    if (gaps.length) { excluded.push({ label: lot.label, reason: `assay lacks ${gaps.join(", ")}` }); continue; }
    candidates.push({ key: lot.lot_id, kind: lot.kind, label: lot.label, cap: Math.min(lot.available_kg, request.charge_kg), comp: lot.composition, cost: lot.cost_per_kg });
  }
  for (const m of inputs.materials) {
    if (skip.has(m.id)) { excluded.push({ label: m.name, reason: "excluded by you" }); continue; }
    const gaps = elements.filter((e) => m.composition[e] === undefined);
    if (gaps.length) { excluded.push({ label: m.name, reason: `composition lacks ${gaps.join(", ")} (enter 0 where absent)` }); continue; }
    candidates.push({ key: m.id, kind: "material", label: m.name, cap: request.charge_kg, comp: m.composition, cost: m.cost_per_kg });
  }
  if (!candidates.length) return empty("No lot or charge material has a complete assay for this alloy's limits.");

  const output = request.charge_kg * (1 - lossPercent / 100);
  const targets = elements.map((e) => {
    const { min, max } = inputs.specification!.limits[e];
    const u = inputs.recoveries[e]?.assay_uncertainty_percent ?? 0;
    return { element: e, min, max, target_min: min > 0 ? min + u : 0, target_max: max - u, recovery: (inputs.recoveries[e]?.recovery_percent ?? 100) / 100 };
  });
  const squeezed = targets.filter((t) => t.target_min > t.target_max);
  if (squeezed.length) return empty(`The assay uncertainty for ${squeezed.map((t) => t.element).join(", ")} is wider than the specification allows; no charge can be shown to comply.`);

  const rows: LpRow[] = [{ coef: candidates.map(() => 1), rel: "=", rhs: request.charge_kg }];
  candidates.forEach((cand, j) => rows.push({ coef: candidates.map((_, k) => (k === j ? 1 : 0)), rel: "<=", rhs: cand.cap }));
  for (const t of targets) {
    const coef = candidates.map((cand) => cand.comp[t.element] * t.recovery);
    rows.push({ coef, rel: "<=", rhs: t.target_max * output });
    if (t.target_min > 0) rows.push({ coef, rel: ">=", rhs: t.target_min * output });
  }
  if (request.max_scrap_share_percent !== undefined) {
    rows.push({ coef: candidates.map((c) => (c.kind === "scrap" ? 1 : 0)), rel: "<=", rhs: request.charge_kg * request.max_scrap_share_percent / 100 });
  }

  const build = (objective: Plan["objective"], c: number[]): Plan => {
    const result = solveLinearProgram(c, rows);
    if (result.status !== "optimal") return { objective, feasible: false, reason: "No combination of the available lots and materials meets every limit. Add primary aluminium or master alloy, or review the excluded lots.", lines: [], predicted: [], scrap_kg: 0, purchased_kg: 0, total_cost: null, cost_per_kg: null };
    const lines = candidates.map((cand, j) => ({ key: cand.key, kind: cand.kind, label: cand.label, kg: kg(result.x[j]) })).filter((l) => l.kg > 0);
    const predicted = targets.map((t) => ({ element: t.element, min: t.min, max: t.max, target_min: round(t.target_min, 4), target_max: round(t.target_max, 4),
      predicted: round(candidates.reduce((sum, cand, j) => sum + result.x[j] * cand.comp[t.element] * t.recovery, 0) / output, 4) }));
    const costKnown = inputs.can_see_cost && lines.every((l) => candidates.find((cand) => cand.key === l.key)!.cost !== null);
    const total = costKnown ? lines.reduce((sum, l) => sum + l.kg * candidates.find((cand) => cand.key === l.key)!.cost!, 0) : null;
    const scrap = lines.filter((l) => l.kind === "scrap").reduce((sum, l) => sum + l.kg, 0);
    return { objective, feasible: true, lines, predicted, scrap_kg: kg(scrap), purchased_kg: kg(request.charge_kg - scrap),
      total_cost: total === null ? null : round(total, 2), cost_per_kg: total === null ? null : round(total / request.charge_kg, 4) };
  };

  const plans: Plan[] = [build("most_scrap", candidates.map((c) => (c.kind === "scrap" ? 0 : 1)))];
  if (!inputs.can_see_cost) notices.push("Costs are shown only to accounts and owners; the plan maximises scrap use.");
  else if (candidates.some((c) => c.cost === null)) notices.push(`No cost on record for ${candidates.filter((c) => c.cost === null).map((c) => c.label).join(", ")}; the lowest-cost plan is not available.`);
  else plans.unshift(build("lowest_cost", candidates.map((c) => c.cost!)));
  return { ready: true, notices, excluded, melt_loss_percent: lossPercent, melt_loss_basis: lossBasis, plans, can_see_cost: inputs.can_see_cost };
}
