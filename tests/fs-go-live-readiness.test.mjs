import assert from "node:assert/strict";
import test from "node:test";
import { buildReadinessChecklist, goLiveEvidenceInput, goLiveReadinessSchema } from "../lib/go-live/readiness.ts";

const id = "f8800000-0000-4000-8000-000000000001";
const businessDay = "2026-12-05";
const empty = { total: 0, complete: 0 };
const snapshot = {
  business_day: businessDay,
  roles: {},
  masters: { profiles: empty, dies: empty, alloys: empty, customers: empty, presses: empty },
  opening: null,
  evidence: []
};

test("an empty company and pending invitations leave go-live checks open", () => {
  const emptyChecklist = buildReadinessChecklist(goLiveReadinessSchema.parse(snapshot));
  assert.equal(emptyChecklist.percent, 0);
  assert.equal(emptyChecklist.total, 22);
  assert.ok(emptyChecklist.sections.flatMap(section => section.checks).every(check => !check.ready));

  const salesWalkthrough = { id, check_key: "role:sales", passed: true, checked_on: businessDay,
    reference: "Staging receipt 12", recorded_by: "Test owner", recorded_at: "2026-12-05T04:00:00+00:00" };
  const base = { ...snapshot, evidence: [salesWalkthrough] };
  const pending = buildReadinessChecklist(goLiveReadinessSchema.parse({ ...base, roles: { sales: { active: 0, invited: 1 } } }));
  assert.equal(pending.complete, 0);
  assert.match(pending.sections[0].checks.find(check => check.key === "role:sales").description, /awaiting acceptance/);

  const active = buildReadinessChecklist(goLiveReadinessSchema.parse({ ...base, roles: { sales: { active: 1, invited: 0 } } }));
  assert.equal(active.complete, 1);
  assert.equal(active.percent, 4);
});

test("only complete master counts, signed cutover and passed evidence contribute to readiness", () => {
  const data = goLiveReadinessSchema.parse({ ...snapshot,
    masters: { ...snapshot.masters, profiles: { complete: 2, total: 2 }, dies: { complete: 1, total: 2 } },
    opening: { status: "signed_off", signed: true, cutover_date: businessDay },
    evidence: [{ id, check_key: "gst_sandbox", passed: false, checked_on: businessDay, reference: "GST test withheld",
      recorded_by: "Admin", recorded_at: "2026-12-05T04:00:00+00:00" }]
  });
  const result = buildReadinessChecklist(data);
  assert.equal(result.complete, 2);
  assert.equal(result.percent, 9);
  // Pilot evidence recorded before Phase 20 still parses, but those checks are now mandatory gates, not checklist items.
  assert.equal(result.sections.flatMap(section => section.checks).some(check => check.key === "gst_sandbox"), false);
  assert.equal(goLiveReadinessSchema.safeParse({ ...snapshot, masters: { ...snapshot.masters, profiles: { complete: 3, total: 2 } } }).success, false);
});

test("evidence validates known checks, calendar dates and single-line references", () => {
  const input = { id, previousId: null, checkKey: "role:sales", passed: true, checkedOn: businessDay, reference: "  Restore test 8  " };
  assert.equal(goLiveEvidenceInput.parse(input).reference, "Restore test 8");
  assert.equal(goLiveEvidenceInput.safeParse({ ...input, checkKey: "role:superuser" }).success, false);
  assert.equal(goLiveEvidenceInput.safeParse({ ...input, checkKey: "backup_restore" }).success, false);
  assert.equal(goLiveEvidenceInput.safeParse({ ...input, checkedOn: "2026-02-30" }).success, false);
  assert.equal(goLiveEvidenceInput.safeParse({ ...input, reference: "contains\ncontrols" }).success, false);
});
