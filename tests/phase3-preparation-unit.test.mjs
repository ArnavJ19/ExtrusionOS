import test from "node:test";
import assert from "node:assert/strict";
import { deadlinesSchema, leadTimesInputSchema, preparationCommandSchema, routeLabel, statusLabel } from "../lib/workflow/preparation-deadlines.ts";

test("lead-time input: numbers or null within limits; unknown keys and negatives refused", () => {
  assert.ok(leadTimesInputSchema.safeParse({ risk_buffer_hours: 2, billet_purchase_lead_days: null }).success);
  assert.equal(leadTimesInputSchema.safeParse({ risk_buffer_hours: -1 }).success, false);
  assert.equal(leadTimesInputSchema.safeParse({ billet_purchase_lead_days: 121 }).success, false);
  assert.equal(leadTimesInputSchema.safeParse({ press_speed: 1 }).success, false);
  assert.equal(leadTimesInputSchema.safeParse({ risk_buffer_hours: "2" }).success, false);
  assert.equal(preparationCommandSchema.safeParse({ command: "lead_times.delete" }).success, false);
  assert.ok(preparationCommandSchema.safeParse({ command: "deadlines.list" }).success);
});

test("deadline response: numeric strings become numbers, unset hours stay null; labels are readable", () => {
  const parsed = deadlinesSchema.parse({
    rows: [{ production_job_id: "j", job_number: "JOB-1", order_id: null, machine_id: "m", queue_rank: 2, planned_start_at: "2026-12-14T04:30:00Z", job_status: "planned",
      billet: { status: "late", route: "cast", deadline: "2026-12-13T15:30:00Z", hours: "11.00", short: 5 },
      die: { status: "lead_time_not_set", route: "preheat", deadline: null, hours: null } , overall: "late" }],
    lead_times: { risk_buffer_hours: 2 }, preheat_soak_hours: "2.0000", can_edit: false
  });
  assert.equal(parsed.rows[0].billet.hours, 11);
  assert.equal(parsed.rows[0].die.hours, null);
  assert.equal(parsed.preheat_soak_hours, 2);
  assert.equal(statusLabel("due_within_24h"), "Due within 24 h");
  assert.equal(routeLabel("correct_and_preheat"), "Correct, then preheat");
  assert.equal(statusLabel("something_new"), "something new");
});
