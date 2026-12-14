import test from "node:test";
import assert from "node:assert/strict";
import { solveLinearProgram } from "../lib/foundry/linear-program.ts";
import { adviceRequestSchema, adviseCharge, advisorInputsSchema } from "../lib/foundry/charge-advisor.ts";

test("linear program: finds the optimum, reports infeasible and respects equality rows", () => {
  // minimise 2a + 3b, a + b = 10, a <= 4
  const r = solveLinearProgram([2, 3], [{ coef: [1, 1], rel: "=", rhs: 10 }, { coef: [1, 0], rel: "<=", rhs: 4 }]);
  assert.equal(r.status, "optimal");
  assert.deepEqual(r.x.map((v) => Math.round(v * 1e6) / 1e6), [4, 6]);
  assert.equal(solveLinearProgram([1], [{ coef: [1], rel: ">=", rhs: 5 }, { coef: [1], rel: "<=", rhs: 3 }]).status, "infeasible");
});

const base = (overrides = {}) => advisorInputsSchema.parse({
  alloy: "6063", can_see_cost: true,
  specification: { revision: 1, reference: "IS 733", limits: { Mg: { min: 0.45, max: 0.9 }, Si: { min: 0.2, max: 0.6 }, Fe: { min: 0, max: 0.35 }, OthersTotal: { min: 0, max: 0.15 } } },
  lots: [
    { kind: "scrap", lot_id: "s1", label: "SCR-1", alloy: "6063", available_kg: 600, category: "saw_cut", quality: "clean", composition: { Mg: 0.5, Si: 0.45, Fe: 0.3 }, cost_per_kg: 150 },
    { kind: "scrap", lot_id: "s2", label: "SCR-2 high Fe", alloy: "6063", available_kg: 800, category: "saw_cut", quality: "mixed", composition: { Mg: 0.4, Si: 0.4, Fe: 0.6 }, cost_per_kg: 120 },
    { kind: "scrap", lot_id: "s3", label: "SCR-3 no assay", alloy: "6063", available_kg: 900, category: "saw_cut", quality: "clean", composition: null, cost_per_kg: 100 },
  ],
  materials: [
    { id: "m1", name: "P1020 ingot", kind: "primary_aluminium", composition: { Mg: 0, Si: 0.1, Fe: 0.2 }, cost_per_kg: 240 },
    { id: "m2", name: "Mg ingot", kind: "alloying_metal", composition: { Mg: 99.8, Si: 0, Fe: 0.05 }, cost_per_kg: 400 },
  ],
  recoveries: { Mg: { recovery_percent: 90, assay_uncertainty_percent: 0.02 }, Si: { recovery_percent: 100, assay_uncertainty_percent: 0.02 }, Fe: { recovery_percent: 100, assay_uncertainty_percent: 0.01 } },
  melt_loss: { heats: 4, mean_percent: 3 },
  ...overrides,
});

test("advisor: every plan keeps each predicted element inside the uncertainty-narrowed limits and uses only lots with an assay", () => {
  const advice = adviseCharge(base(), adviceRequestSchema.parse({ alloy: "6063", charge_kg: 1000 }));
  assert.equal(advice.ready, true);
  assert.deepEqual(advice.plans.map((p) => p.objective), ["lowest_cost", "most_scrap"]);
  assert.ok(advice.excluded.some((e) => e.label === "SCR-3 no assay" && e.reason === "no assay on record"));
  for (const plan of advice.plans) {
    assert.equal(plan.feasible, true);
    assert.equal(Math.round(plan.lines.reduce((s, l) => s + l.kg, 0)), 1000);
    for (const e of plan.predicted) assert.ok(e.predicted >= e.target_min - 1e-6 && e.predicted <= e.target_max + 1e-6, `${plan.objective} ${e.element} ${e.predicted}`);
    assert.ok(!plan.lines.some((l) => l.key === "s3"));
  }
  const [cheap, scrap] = advice.plans;
  assert.ok(cheap.total_cost <= scrap.total_cost + 0.01, "the lowest-cost plan is never dearer");
  assert.ok(scrap.scrap_kg >= cheap.scrap_kg - 0.001, "the most-scrap plan never uses less scrap");
  assert.match(advice.melt_loss_basis, /last 4 weighed heats/);
  assert.ok(advice.notices.some((n) => /recommendation/.test(n)));
});

test("advisor: hides cost from roles outside accounts, says what is missing and never invents a specification", () => {
  const blind = adviseCharge(base({ can_see_cost: false }), adviceRequestSchema.parse({ alloy: "6063", charge_kg: 1000 }));
  assert.deepEqual(blind.plans.map((p) => p.objective), ["most_scrap"]);
  assert.equal(blind.plans[0].total_cost, null);
  const noRecovery = adviseCharge(base({ recoveries: {} }), adviceRequestSchema.parse({ alloy: "6063", charge_kg: 1000 }));
  assert.ok(noRecovery.notices.some((n) => /No recorded recovery or assay uncertainty for Mg, Si, Fe/.test(n)));
  const unspecified = adviseCharge(base({ specification: null }), adviceRequestSchema.parse({ alloy: "6063", charge_kg: 1000 }));
  assert.equal(unspecified.ready, false);
  assert.match(unspecified.notices[0], /No approved specification/);
  const impossible = adviseCharge(base({ materials: [] }), adviceRequestSchema.parse({ alloy: "6063", charge_kg: 1000, excluded: ["s1"] }));
  assert.equal(impossible.plans.every((p) => !p.feasible), true, "high-iron scrap alone cannot meet 6063");
  const tooTight = adviseCharge(base({ recoveries: { Fe: { recovery_percent: 100, assay_uncertainty_percent: 0.2 } } }), adviceRequestSchema.parse({ alloy: "6063", charge_kg: 1000 }));
  assert.equal(tooTight.ready, true);
  const squeezed = adviseCharge(base({ recoveries: { Si: { recovery_percent: 100, assay_uncertainty_percent: 0.25 } } }), adviceRequestSchema.parse({ alloy: "6063", charge_kg: 1000 }));
  assert.equal(squeezed.ready, false);
  assert.match(squeezed.notices[0], /uncertainty for Si is wider/);
});

test("foundry commands: compositions are read strictly and standards must come to more than zero", async () => {
  const { foundryIntelCommandSchema, parseComposition } = await import("../lib/workflow/foundry-intel.ts");
  assert.deepEqual(parseComposition("Mg 0.5, Si=0.4; Fe: 0.2%"), { Mg: 0.5, Si: 0.4, Fe: 0.2 });
  assert.equal(parseComposition("magnesium 0.5"), null);
  assert.equal(parseComposition("Mg 0.5, Mg 0.6"), null);
  assert.equal(foundryIntelCommandSchema.safeParse({ command: "material.save", name: "Al-10Mg", kind: "master_alloy", composition: { Mg: 10, Si: 95 }, certificate_reference: "C1" }).success, false);
  assert.ok(foundryIntelCommandSchema.safeParse({ command: "material.save", name: "Al-10Mg", kind: "master_alloy", composition: { Mg: 10, Si: 0.1 }, certificate_reference: "C1" }).success);
  assert.equal(foundryIntelCommandSchema.safeParse({ command: "standard.propose", alloy: "6063", effective_from: "2026-12-01", metal_per_kg: 0, additions_per_kg: 0, conversion_per_kg: 0, credits_per_kg: 0, basis: "Budget" }).success, false);
  assert.equal(foundryIntelCommandSchema.safeParse({ command: "cost.finalize", heat_id: "11111111-1111-4111-8111-111111111111", conversion: { power: { amount: 1, reference: "x1" } } }).success, false);
  assert.equal(foundryIntelCommandSchema.safeParse({ command: "recovery.set", element: "mg", recovery_percent: 90, assay_uncertainty_percent: 0.01, source_reference: "Trial" }).success, false);
});
