import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DIE_ENGINEERING_READS, DIE_PASSPORT_READERS, MAINTENANCE_READERS, dieEngineeringCommandSchema, fitnessSummary, thresholdProposal, workOrderActions,
} from "../lib/dies/engineering.ts";

const id = "00000000-0000-4000-8000-000000000901";
const parse = (input) => dieEngineeringCommandSchema.safeParse(input);

test("P9 command schema: approvals need exactly the field of their kind", () => {
  assert.equal(parse({ command: "approval.add", die_id: id, approval_kind: "press", machine_id: id, note: "Trial passed" }).success, true);
  assert.equal(parse({ command: "approval.add", die_id: id, approval_kind: "press", note: "Trial passed" }).success, false);
  assert.equal(parse({ command: "approval.add", die_id: id, approval_kind: "alloy", alloy: "6063", machine_id: id, note: "Trial passed" }).success, false);
  assert.equal(parse({ command: "approval.add", die_id: id, approval_kind: "billet", billet_diameter_mm: "178", billet_length_min_mm: "600",
    billet_length_max_mm: "500", note: "Trial passed" }).success, false, "longest shorter than shortest");
  assert.equal(parse({ command: "approval.add", die_id: id, approval_kind: "billet", billet_diameter_mm: "178", billet_length_min_mm: "", note: "Trial passed" }).success, true,
    "blank optional fields from a form are ignored");
});

test("P9 command schema: work orders, failures and observations", () => {
  assert.equal(parse({ command: "work_order.create", asset_kind: "machine", machine_id: id, source_kind: "manual", title: "Check puller", priority: "normal" }).success, true);
  assert.equal(parse({ command: "work_order.create", asset_kind: "machine", machine_id: id, source_kind: "breakdown", title: "Check puller", priority: "normal" }).success, false);
  assert.equal(parse({ command: "work_order.create", asset_kind: "die", machine_id: id, source_kind: "manual", title: "Polish die", priority: "normal" }).success, false);
  assert.equal(parse({ command: "work_order.create", asset_kind: "machine", machine_id: id, source_kind: "manual", source_id: id, title: "Check puller", priority: "normal" }).success, false);
  assert.equal(parse({ command: "failure.record", die_id: id, occurred_at: "2026-12-14T10:00:00+05:30", failure_mode: "washout", description: "Washout at bearing" }).success, true);
  assert.equal(parse({ command: "failure.record", die_id: id, occurred_at: "yesterday", failure_mode: "washout", description: "Washout at bearing" }).success, false);
  assert.equal(parse({ command: "observation.add", die_id: id, production_job_id: id, trial_id: id, characteristic: "Wall", nominal_mm: 1, lower_tolerance_mm: 0.1,
    upper_tolerance_mm: 0.1, observed_mm: 1 }).success, false, "a job or a trial, not both");
  assert.equal(parse({ command: "passport", die_id: id, company_id: id }).success, false, "company never comes from the client");
  assert.equal(parse({ command: "die.retire", die_id: id }).success, false);
});

test("P9 reads are exactly the non-writing commands", () => {
  assert.deepEqual([...DIE_ENGINEERING_READS].sort(), ["conditions", "fitness", "passport", "reliability", "risks", "rule.list", "technicians", "work_order.get", "work_order.list"]);
  for (const role of MAINTENANCE_READERS) assert.ok(role === "sales" || role === "sales_manager" || DIE_PASSPORT_READERS.includes(role));
  assert.equal(MAINTENANCE_READERS.includes("sales"), false, "sales read die fitness, not machine reliability");
});

test("P9 work order actions follow status and who holds the work", () => {
  assert.deepEqual(workOrderActions({ status: "open", is_technician: false }, "production_manager"), { assign: true, start: false, parts: true, complete: false, cancel: true });
  assert.deepEqual(workOrderActions({ status: "assigned", is_technician: true }, "production"), { assign: false, start: true, parts: true, complete: false, cancel: false });
  assert.deepEqual(workOrderActions({ status: "in_progress", is_technician: false }, "production"), { assign: false, start: false, parts: false, complete: false, cancel: false });
  assert.deepEqual(workOrderActions({ status: "done", is_technician: true }, "owner"), { assign: false, start: false, parts: false, complete: false, cancel: false });
});

test("P9 fitness summaries and threshold proposals", () => {
  const base = { die_id: id, die_number: "D-1", evaluated_at: "", enforced: false, policy: "" };
  assert.match(fitnessSummary({ ...base, fit: false, blocking: [{ code: "x", reason: "r" }], advisories: [] }), /^Not fit to run: 1 blocking reason\./);
  assert.match(fitnessSummary({ ...base, fit: true, blocking: [], advisories: [{ code: "a", reason: "r" }, { code: "b", reason: "r" }] }), /2 advisories/);
  const row = { die_type: "porthole", observations: 6, median_kg: 10000, p25_kg: 9000, recommended_warn_at_kg: 9000, confidence: "low", current_warn_at_kg: null };
  const proposal = thresholdProposal(row, "Limits.");
  assert.deepEqual({ ...proposal, rationale: undefined }, { die_type: "porthole", basis: "kg_since_service", service_event: "nitriding", warn_at: "9000", rationale: undefined });
  assert.ok(proposal.rationale.length <= 500 && proposal.rationale.includes("6 recorded nitriding services"));
  assert.equal(thresholdProposal({ ...row, recommended_warn_at_kg: null, confidence: "insufficient" }, "x"), null);
});

test("P9 pages reach the database only through the server action and never send a company id", () => {
  for (const file of ["app/(dashboard)/dies/[id]/passport/page.tsx", "app/(dashboard)/maintenance/work-orders/page.tsx", "app/(dashboard)/maintenance/reliability/page.tsx",
    "app/(dashboard)/dies/conditions/page.tsx", "components/modules/dies/engineering.tsx"]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /die_engineering_command/, `${file} calls the action, not the RPC`);
    assert.doesNotMatch(source, /company_id:/, file);
  }
  const action = readFileSync(new URL("../lib/actions/die-engineering.ts", import.meta.url), "utf8");
  assert.match(action, /dieEngineeringCommandSchema\.safeParse/);
  assert.match(action, /This feature is not available yet/);
});
