import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { flowStress, recommendPress, shapeFactor } from "../lib/calculations/press-selection.ts";
import { toPressProfile } from "../lib/production/press-recommendation.ts";

const require = createRequire(import.meta.url);
require("tsx/cjs");
const { machineSchema } = require("../lib/validations/schemas.ts");

const presses = [
  { machine_id: "big", machine_name: "1450 T Press", capacity_ton: 1450, billet_diameter_mm: 152.4 },
  { machine_id: "small", machine_name: "750 T Press", capacity_ton: 750, billet_diameter_mm: 127 }
];
const solid = { kg_per_m: 0.683, ccd_mm: 27, wall_mm: 10, section: "solid", alloy: "6063" };
const heavy = { kg_per_m: 2.69, ccd_mm: 149, wall_mm: 1.6, section: "hollow", alloy: "6063" };
const by = (result, id) => result.options.find(o => o.machine_id === id);

test("a small bar goes to the 750 t press and a wide hollow section to the 1450 t press", () => {
  assert.equal(recommendPress(solid, presses).recommended, "small");
  assert.equal(recommendPress(heavy, presses).recommended, "big");
  assert.equal(by(recommendPress(heavy, presses), "small").suitable, true, "the planner can still use the other press");
});

test("the numbers agree with each other: ratio, ram speed, force, output and hours", () => {
  for (const profile of [solid, heavy]) for (const o of recommendPress(profile, presses, 1000).options) {
    const bore = o.machine_id === "big" ? 160 : 133;
    const area = profile.kg_per_m / 2700 * 1e6;
    assert.ok(Math.abs(o.extrusion_ratio - Math.PI / 4 * bore ** 2 / (area * o.cavities)) < 0.1);
    assert.ok(Math.abs(o.ram_speed_mm_s - o.exit_speed_m_min * 1000 / 60 / o.extrusion_ratio) < 0.15);
    assert.ok(Math.abs(o.force_ton - o.pressure_mpa * Math.PI / 4 * bore ** 2 / 9806.65) <= 2);
    const good = o.pieces_per_push * o.cut_length_m * profile.kg_per_m;
    const billet = 2700 * Math.PI / 4 * o.billet_diameter_mm ** 2 * o.billet_length_mm / 1e9;
    assert.ok(Math.abs(o.recovery_percent - good / billet * 100) < 0.1);
    assert.ok(Math.abs(o.hours - (1000 / o.kg_per_hour + 20 / 60)) < 0.1);
    assert.ok(o.runout_m <= 30 && o.load_percent <= 100 && o.exit_temperature_c <= 556);
  }
});

test("hotter metal is softer, faster strain is harder, thinner sections need more force", () => {
  assert.ok(flowStress("6063", 480, 5) < flowStress("6063", 440, 5));
  assert.ok(flowStress("6063", 460, 20) > flowStress("6063", 460, 2));
  assert.equal(shapeFactor(Math.PI * 20, Math.PI * 100), 1);
  assert.ok(shapeFactor(400, 300) > shapeFactor(200, 300));
});

test("a stronger alloy loads the same press more", () => {
  const load = alloy => by(recommendPress({ ...solid, alloy }, presses), "big").force_ton;
  assert.ok(load("6082") > load("6063"));
});

test("a section too wide for a container rules that press out with the reason", () => {
  const result = recommendPress({ ...heavy, ccd_mm: 190 }, presses);
  assert.equal(result.recommended, "big");
  assert.match(by(result, "small").blockers[0], /too wide/);
  assert.equal(recommendPress({ ...heavy, ccd_mm: 400 }, presses).recommended, null);
});

test("entered press limits replace the typical figures", () => {
  const measured = { ...presses[0], container_diameter_mm: 158, min_billet_mm: 300, max_billet_mm: 700, butt_mm: 20, runout_m: 26, front_crop_m: 0.4, back_crop_m: 0.6 };
  const o = recommendPress(solid, [measured]).options[0];
  assert.ok(o.billet_length_mm >= 300 && o.billet_length_mm <= 700 && o.runout_m <= 26);
  assert.ok(!o.assumed.includes("container bore") && !o.assumed.includes("run-out table"));
  assert.ok(recommendPress(solid, presses).options[0].assumed.includes("container bore"));
});

test("a press the profile does not list is never recommended, by name or by code", () => {
  const coded = presses.map((p, i) => ({ ...p, machine_code: `MACH-${i + 1}` }));
  for (const list of [["1450 T Press"], ["MACH-1"]]) {
    const result = recommendPress({ ...solid, compatible_presses: list }, coded);
    assert.equal(result.recommended, "big");
    assert.match(by(result, "small").blockers[0], /does not list it as a compatible press/);
  }
  assert.equal(recommendPress({ ...solid, compatible_presses: ["Old press"] }, coded).recommended, null);
  for (const open of [[], null]) assert.equal(recommendPress({ ...solid, compatible_presses: open }, coded).recommended, "small");
  assert.deepEqual(toPressProfile({ compatible_presses: ["1450 T Press"] }).compatible_presses, ["1450 T Press"]);
});

test("each option says how many cavities it assumes and how many the die record shows", () => {
  const light = { ...solid, kg_per_m: 0.2 };
  const assumed = by(recommendPress(light, presses), "small");
  assert.ok(assumed.suitable && assumed.cavities > assumed.recorded_cavities && assumed.recorded_cavities === 1);
  const recorded = by(recommendPress({ ...light, cavities: 3 }, presses), "small");
  assert.deepEqual([recorded.cavities, recorded.recorded_cavities], [3, 3]);
});

test("no guess is made from missing or doubtful data", () => {
  assert.deepEqual(recommendPress({ ...solid, kg_per_m: null, ccd_mm: 0 }, presses).missing, ["section weight", "overall size (circumscribing circle)"]);
  assert.equal(recommendPress({ ...solid, alloy: "7075" }, presses).ok, false);
  assert.equal(recommendPress(toPressProfile({ section_weight_kg_per_m: 1, circumscribing_circle_diameter_mm: 40, alloy: "6063", notes: "CHECK: weight" }), presses).ok, false);
  assert.equal(recommendPress(solid, [{ ...presses[0], billet_diameter_mm: null }]).ok, false);
  assert.deepEqual(recommendPress(solid, [presses[0], { ...presses[1], capacity_ton: null }]).skipped, ["750 T Press"]);
});

test("the machine form takes a billet diameter, and leaves it empty for other machines", () => {
  const base = { machine_name: "Press", machine_type: "extrusion_press" };
  assert.equal(machineSchema.parse({ ...base, billet_diameter_inch: "6" }).billet_diameter_inch, 6);
  for (const empty of ["", null]) assert.equal(machineSchema.parse({ ...base, billet_diameter_inch: empty }).billet_diameter_inch, null);
  assert.equal(machineSchema.safeParse({ ...base, billet_diameter_inch: 60 }).success, false);
});
