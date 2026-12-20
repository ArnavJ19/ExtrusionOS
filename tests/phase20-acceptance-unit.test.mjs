import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  GATE_GUIDANCE, GATE_KEYS, TRACKS, acceptanceCommandSchema, currentRelease, evidenceRecordInput, groupGates, verdicts,
} from "../lib/go-live/acceptance.ts";
import { COMPATIBILITY_FUNCTIONS } from "../lib/continuity/continuity.ts";
import { goLiveEvidenceInput } from "../lib/go-live/readiness.ts";

// Phase 20 §55: the gate contract matches the migration, the app keeps verdicts apart and never averages, and the
// final-development documents §57 requires exist. Static checks; no database.
const read = (path) => readFileSync(path, "utf8");
const migration = read("supabase/migrations/20261216500000_phase20_acceptance_gates.sql");
const catalogue = [...migration.matchAll(/'key','([a-z_]+)','track','([a-z]+)','basis','([a-z]+)','release_bound',(true|false),'na_allowed',(true|false)/g)]
  .map(([, key, track, basis, release, na]) => ({ key, track, basis, release: release === "true", na: na === "true" }));

test("P20 §55: the 27 gates and their tracks are the same in the app and the database", () => {
  assert.equal(catalogue.length, 27);
  assert.deepEqual(catalogue.map((g) => g.key), [...GATE_KEYS]);
  const per = Object.fromEntries(TRACKS.map((t) => [t, catalogue.filter((g) => g.track === t).length]));
  assert.deepEqual(per, { engineering: 6, manufacturing: 7, finance: 6, factory: 8 });
  // Guidance exists exactly for gates that take a recorded result; release-bound gates are all engineering.
  for (const g of catalogue) {
    assert.equal(g.key in GATE_GUIDANCE, g.basis !== "automatic", g.key);
    if (g.release) assert.equal(g.track, "engineering", g.key);
  }
  assert.ok(COMPATIBILITY_FUNCTIONS.includes("acceptance_command"), "the continuity compatibility check covers the gates RPC");
});

test("P20 §55: one open gate blocks its verdict; engineering and factory acceptance are reported apart", () => {
  const gate = (key, track, state) => ({ key, track, state });
  const all = catalogue.map((g) => gate(g.key, g.track, "passed"));
  assert.deepEqual(verdicts({ gates: all }), { engineering: { passed: true, blocking: 0 }, factory: { passed: true, blocking: 0 }, release: { authorised: true, blocking: 0 } });
  const oneFactory = all.map((g) => g.key === "fac_parallel_run" ? { ...g, state: "awaiting_review" } : g);
  const v = verdicts({ gates: oneFactory });
  assert.equal(v.engineering.passed, true); assert.equal(v.factory.passed, false); assert.equal(v.release.authorised, false);
  const grouped = groupGates(oneFactory.map((g) => ({ ...g, label: g.key })));
  assert.deepEqual(grouped.map((x) => x.track), [...TRACKS]);
  assert.equal(grouped.find((x) => x.track === "factory").gates[0].key, "fac_parallel_run", "blocking gates first");
  // The overview page shows no average readiness percentage.
  const page = read("app/(dashboard)/settings/go-live/page.tsx");
  assert.doesNotMatch(page, /percent/);
});

test("P20 §55: inputs refuse credentials, bad commits and unknown gates; only the server supplies the build commit", () => {
  const base = { id: "20200000-0000-4000-8000-000000000001", previous_id: null, gate_key: "fin_gst", outcome: "not_applicable", checked_on: "2026-12-19",
    reference: "GST e-invoicing not required below turnover limit" };
  assert.equal(evidenceRecordInput.safeParse(base).success, true);
  assert.equal(evidenceRecordInput.safeParse({ ...base, reference: "https://u:p@x.example/f" }).success, false);
  assert.equal(evidenceRecordInput.safeParse({ ...base, reference: "see ?token=abc" }).success, false);
  assert.equal(evidenceRecordInput.safeParse({ ...base, gate_key: "eng_everything" }).success, false);
  assert.equal(evidenceRecordInput.safeParse({ ...base, release_ref: "abc123" }).success, false);
  assert.equal(acceptanceCommandSchema.safeParse({ command: "status", payload: { release_ref: "a".repeat(40) } }).success, false, "the browser cannot claim a commit");
  assert.equal(currentRelease({ VERCEL_GIT_COMMIT_SHA: "A".repeat(40) }), "a".repeat(40));
  assert.equal(currentRelease({ VERCEL_GIT_COMMIT_SHA: "abc" }), null);
  assert.equal(currentRelease({}), null);
  // The setup checklist now records only role walkthroughs; the old pilot checks are gates.
  const walk = { id: base.id, previousId: null, checkKey: "role:factory_manager", passed: true, checkedOn: "2026-12-19", reference: "Walkthrough sheet" };
  assert.equal(goLiveEvidenceInput.safeParse(walk).success, true);
  assert.equal(goLiveEvidenceInput.safeParse({ ...walk, checkKey: "gst_sandbox" }).success, false);
});

test("P20 §57: every mandatory development document exists", () => {
  for (const name of ["00_MASTER_REQUIREMENTS_MATRIX", "01_CURRENT_STATE_AUDIT", "02_ARCHITECTURE_CONSOLIDATION", "03_DATABASE_AUTHORITY_REGISTER",
    "04_WORKFLOW_AND_EVENT_REGISTER", "05_SOP_ENFORCEMENT_REGISTER", "06_SECURITY_AND_ACCESS_MATRIX", "07_IMPLEMENTATION_PROGRESS",
    "08_TEST_AND_REGRESSION_REGISTER", "09_PERFORMANCE_BENCHMARKS", "10_FACTORY_ACCEPTANCE_CHECKLIST", "11_MIGRATION_AND_DEPLOYMENT_PLAN",
    "12_DISASTER_RECOVERY_RUNBOOK", "13_EXTERNAL_CONFIGURATION_REGISTER", "14_BUSINESS_POLICY_DECISIONS", "15_FINAL_RELEASE_REPORT",
    "16_CONTINUATION_CHECKPOINT"]) assert.ok(existsSync(`docs/final-development/${name}.md`), name);
  assert.ok(existsSync("docs/final-development/requirements-register.json"));
  const checklist = read("docs/final-development/10_FACTORY_ACCEPTANCE_CHECKLIST.md");
  for (const key of GATE_KEYS) assert.ok(checklist.includes(`\`${key}\``), `${key} is in the factory acceptance checklist`);
});
