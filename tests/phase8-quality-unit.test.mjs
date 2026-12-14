import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CAPABILITY_MIN_READINGS, capabilityGate, evaluateSpc } from "../lib/calculations/spc.ts";
import { FIRST_PASS_MIN_JOBS, decisionSummary, firstPassView, pareto, qualityReleaseCommandSchema, restrictionFits } from "../lib/quality/release.ts";

// Phase 8 §24–26 pure rules: capability gating, Pareto, first-pass presentation, restriction fit and command validation.
const limits = { nominal: 1.4, lower: 1.3, upper: 1.5 };
// A stable, centred series: small alternating variation around the nominal.
const stable = Array.from({ length: 30 }, (_, i) => 1.4 + (i % 2 ? 0.006 : -0.006) + ((i % 5) - 2) * 0.001);

test("capability: no figure below 25 readings, without both limits, with no variation or with an unstable process", () => {
  const few = evaluateSpc(stable.slice(0, 5), limits);
  assert.equal(few.cpk, null);
  assert.match(few.note, /at least 25 readings; this chart has 5/);
  assert.equal(capabilityGate(stable, { nominal: 1.4, lower: null, upper: 1.5 }).cpk, null);
  assert.match(capabilityGate(Array(30).fill(1.4), limits).note, /same value/);
  const shifted = [...stable.slice(0, 29), 1.47];
  const unstable = capabilityGate(shifted, limits);
  assert.ok(unstable.beyondControl >= 1);
  assert.equal(unstable.cpk, null);
  assert.match(unstable.note, /not stable/);
  assert.equal(CAPABILITY_MIN_READINGS, 25);
});

test("capability: within (Cp/Cpk from the moving range) and overall (Pp/Ppk) for a stable process with enough readings", () => {
  const c = capabilityGate(stable, limits);
  assert.equal(c.beyondControl, 0);
  const mr = stable.slice(1).reduce((a, v, i) => a + Math.abs(v - stable[i]), 0) / (stable.length - 1);
  const mean = stable.reduce((a, b) => a + b, 0) / stable.length;
  assert.ok(Math.abs(c.cp - 0.2 / (6 * mr / 1.128)) < 1e-9);
  assert.ok(Math.abs(c.cpk - Math.min(1.5 - mean, mean - 1.3) / (3 * mr / 1.128)) < 1e-9);
  assert.ok(c.pp > 0 && c.ppk > 0 && c.cpk <= c.cp);
  assert.ok(Math.abs(c.controlUpper - (mean + 2.66 * mr)) < 1e-9);
  assert.match(c.note, /independent and roughly normal/);
});

test("Pareto: largest first, cumulative share, vital few up to 80 %, zero categories dropped", () => {
  const rows = pareto([{ category: "saw_cut", kg: 10 }, { category: "butt_end", kg: 60 }, { category: "rejects", kg: 30 }, { category: "unclassified", kg: 0 }], (r) => r.kg);
  assert.deepEqual(rows.map((r) => r.category), ["butt_end", "rejects", "saw_cut"]);
  assert.deepEqual(rows.map((r) => Math.round(r.cumulative)), [60, 90, 100]);
  assert.deepEqual(rows.map((r) => r.vital), [true, true, false]);
  assert.deepEqual(pareto([], (r) => r.kg), []);
});

test("first-pass yield is a rate only with enough jobs", () => {
  assert.equal(firstPassView({ inspected_jobs: 0, first_pass_jobs: 0, rate: null, sufficient: false }).show, "none");
  const few = firstPassView({ inspected_jobs: 12, first_pass_jobs: 11, rate: 91.7, sufficient: false });
  assert.equal(few.show, "counts");
  assert.match(few.text, new RegExp(`11 of 12 .*at least ${FIRST_PASS_MIN_JOBS}`));
  assert.equal(firstPassView({ inspected_jobs: 40, first_pass_jobs: 38, rate: 95, sufficient: true }).show, "rate");
});

test("restriction kinds fit only their subjects; commands validate before reaching the database", () => {
  assert.ok(restrictionFits("drawing_revision", "drawing_revision"));
  assert.ok(!restrictionFits("drawing_revision", "stock"));
  assert.ok(!restrictionFits("customer", "drawing_revision"));
  assert.ok(restrictionFits("supplier_lot", "supplier"));
  assert.ok(!restrictionFits("supplier_lot", "stock"));
  assert.ok(!restrictionFits("material_identity", "supplier"));
  const id = "00000000-0000-4000-8000-000000000001";
  assert.ok(qualityReleaseCommandSchema.safeParse({ command: "restriction.open", restriction_kind: "customer", subject_kind: "heat", subject_id: id, customer_id: id, reason: "Customer rejects this heat" }).success);
  assert.ok(!qualityReleaseCommandSchema.safeParse({ command: "restriction.open", restriction_kind: "customer", subject_kind: "heat", subject_id: id, reason: "No customer given" }).success);
  assert.ok(!qualityReleaseCommandSchema.safeParse({ command: "restriction.open", restriction_kind: "drawing_revision", subject_kind: "stock", subject_id: id, reason: "Wrong subject kind" }).success);
  assert.ok(!qualityReleaseCommandSchema.safeParse({ command: "document.prepare", document_kind: "ppap", document_number: "PP-1", revision: "A", title: "Level 3 PPAP",
    reference: "QA cabinet 2", customer_required: true }).success);
  assert.ok(!qualityReleaseCommandSchema.safeParse({ command: "decision", kind: "invoice", id }).success);
});

test("decision summary states held, waived and advisory counts plainly", () => {
  const base = { kind: "stock", id: "x", customer_id: null, lineage_records: 4, evaluated_at: "2026-12-14T10:00:00Z" };
  assert.equal(decisionSummary({ ...base, released: false, holds: [{ code: "recall", kind: "heat", id: "h", reason: "r" }], advisories: [], concessions: [] }), "Held: 1 hold applies.");
  assert.equal(decisionSummary({ ...base, released: true, holds: [], advisories: [{ code: "nonconformance", kind: "job", id: "j", reason: "r" }],
    concessions: [{ restriction_id: "r", concession_id: "c", reason: "x" }] }), "Released: no hold applies; 1 restriction waived by concession; 1 advisory to review.");
});

test("the migration keeps release conservative: concessions never waive recall, laboratory, inspection or containment holds", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20261215100000_phase8_quality_release.sql", import.meta.url), "utf8");
  assert.match(sql, /Only a customer or drawing-revision restriction can be waived by concession/);
  assert.match(sql, /h\.restriction_kind in \('customer','drawing_revision'\)/);
  assert.match(sql, /check \(lifted_by is null or lifted_by <> opened_by\)/);
  assert.match(sql, /check \(approved_by is null or approved_by <> requested_by\)/);
  assert.match(sql, /It is not a certification/);
  assert.doesNotMatch(sql, /drop (table|column)/i);
});
