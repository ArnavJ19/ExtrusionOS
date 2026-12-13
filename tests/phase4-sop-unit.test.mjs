import test from "node:test";
import assert from "node:assert/strict";
import { executionStepSchema, guidedCommandSchema, planProblem, runViewSchema } from "../lib/workflow/guided-sop.ts";
import { scanEvidence } from "../lib/sop/scan.ts";

const id = "11111111-1111-4111-8111-111111111111";

test("plan rules: waits, conditions and parallel groups are checked before the database", () => {
  assert.equal(planProblem([{ step_no: 1, kind: "check" }, { step_no: 2, kind: "signature", wait_minutes: 30 }]), null);
  assert.match(planProblem([{ step_no: 1, kind: "check", wait_minutes: 5 }]), /first step/);
  assert.match(planProblem([{ step_no: 1, kind: "check" }, { step_no: 2, kind: "check", when: { step_no: 1, op: "gt", value: 4 } }]), /earlier measurement/);
  assert.match(planProblem([{ step_no: 1, kind: "check", group: "a" }, { step_no: 2, kind: "check" }]), /at least two/);
  assert.match(planProblem([{ step_no: 1, kind: "check", group: "a" }, { step_no: 2, kind: "check", group: "a", wait_minutes: 3 }]), /cannot also wait/);
  assert.equal(planProblem([{ step_no: 1, kind: "measurement", min: 1, max: 2, unit: "mm" }, { step_no: 2, kind: "photo", when: { step_no: 1, op: "lt", value: 1.5 } }]), null);
  assert.equal(executionStepSchema.safeParse({ step_no: 1, kind: "scan", scan_of: "pallet" }).success, false);
  assert.equal(executionStepSchema.safeParse({ step_no: 1, kind: "photo", unit: "mm" }).success, false);
  assert.equal(executionStepSchema.safeParse({ step_no: 1, kind: "check", wait_minutes: 10081 }).success, false);
});

test("step.record evidence fields are bounded; storage paths must be run-shaped", () => {
  const base = { command: "step.record", task_id: id, id, step_no: 1, expected_revision: 1, note: "Seen" };
  assert.ok(guidedCommandSchema.safeParse({ ...base, evidence_path: `${id}/sop_step/${id}/${id}.jpg` }).success);
  assert.equal(guidedCommandSchema.safeParse({ ...base, evidence_path: `../${id}/sop_step/x.jpg` }).success, false);
  assert.equal(guidedCommandSchema.safeParse({ ...base, code: "javascript:alert(1)" }).success, false);
  assert.ok(guidedCommandSchema.safeParse({ ...base, code: "DIE-204", signature: "Operator Vik", instrument_id: id }).success);
});

test("run view accepts the new kinds and defaults the Phase 4 fields for older databases", () => {
  const view = runViewSchema.safeParse({ task_id: id, task_status: "in_progress", priority: "normal", can_start: true, run: null, verification_history: [], next_step: 1,
    steps: [{ step_no: 1, kind: "photo", evidence: null, valid: false, current_source_state: null }] });
  if (!view.success) assert.fail(JSON.stringify(view.error.issues));
  assert.deepEqual(view.data.allowed_steps, []);
  assert.equal(view.data.steps[0].skipped, false);
  assert.equal(view.data.required_competency, null);
});

test("scan input: labels give the record id, typed codes stay codes, links are refused", () => {
  assert.deepEqual(scanEvidence(id), { scan_id: id });
  assert.deepEqual(scanEvidence("DIE-204"), { code: "DIE-204" });
  assert.ok("error" in scanEvidence("https://example.invalid/x"));
  assert.ok("error" in scanEvidence(""));
});
