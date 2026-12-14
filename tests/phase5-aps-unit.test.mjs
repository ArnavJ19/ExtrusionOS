import test from "node:test";
import assert from "node:assert/strict";
import { apsCommandSchema, forecastSchema, loadBand } from "../lib/workflow/aps.ts";

const id = "11111111-1111-4111-8111-111111111111";

test("planning commands are bounded; moves need a timed window and a reason", () => {
  assert.ok(apsCommandSchema.safeParse({ command: "policy.set", frozen_horizon_hours: null }).success);
  assert.equal(apsCommandSchema.safeParse({ command: "policy.set", frozen_horizon_hours: 337 }).success, false);
  assert.equal(apsCommandSchema.safeParse({ command: "policy.set", frozen_horizon_hours: 1.5 }).success, false);
  assert.ok(apsCommandSchema.safeParse({ command: "request.create", slot_id: id, kind: "cancel", reason: "Customer hold" }).success);
  assert.equal(apsCommandSchema.safeParse({ command: "request.create", slot_id: id, kind: "move", reason: "Die late" }).success, false);
  assert.ok(apsCommandSchema.safeParse({ command: "request.create", slot_id: id, kind: "move", reason: "Die late", planned_start_at: "2026-12-14T06:00:00+05:30", planned_end_at: "2026-12-14T09:00:00+05:30" }).success);
  assert.equal(apsCommandSchema.safeParse({ command: "request.approve", id }).success, false, "a decision note is required");
  assert.equal(apsCommandSchema.safeParse({ command: "forecast.load", weeks: 13 }).success, false);
});

test("forecast: unmeasured capacity is never shown as a percentage; only load above capacity is flagged", () => {
  assert.equal(loadBand(null), "not_measured");
  assert.equal(loadBand(1.01), "over");
  assert.equal(loadBand(0.99), "within");
  const parsed = forecastSchema.safeParse({ rows: [{ machine_id: id, machine_name: "Press 1", machine_type: "extrusion_press", press_capacity_ton: "1500", week_start: "2026-12-14",
    measured: true, capacity_kg: "7000", scheduled_kg: "900", unsized_slots: 0, unscheduled_kg: "0", utilisation: "0.129", bottleneck: true }],
    frozen_horizon_hours: null, frozen_until: null, can_set_policy: false, can_decide: false });
  if (!parsed.success) assert.fail(JSON.stringify(parsed.error.issues));
  assert.equal(parsed.data.rows[0].capacity_kg, 7000);
  assert.deepEqual(parsed.data.frozen_slots, []);
});
