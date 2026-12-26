import assert from "node:assert/strict";
import test from "node:test";
import { currentFloorShiftJobs, currentFloorStationWork, floorStationWorkSchema, stationWorkHref } from "../lib/floor/shift-jobs.ts";
import { FLOOR_MESSAGES } from "../lib/i18n/floor.ts";
import { STATIONS } from "../lib/floor/shop-floor.ts";
import { stationGuideCheck, stationGuides } from "../lib/training/station-guides.ts";

const company = "7e500000-0000-4000-8000-000000000001";
const operator = "7e500000-0000-4000-8000-000000000002";
const other = "7e500000-0000-4000-8000-000000000003";
const snapshot = {
  company_id: company, user_id: operator, fetched_at: "2026-12-05T21:30:00+00:00", truncated: false, jobs: [],
  shift: { code: "C", shift_date: "2026-12-05", starts_at: "2026-12-05T16:30:00Z", ends_at: "2026-12-06T00:30:00Z" },
};

test("only a valid cache for this employee and current shift can be restored", () => {
  const now = Date.parse("2026-12-06T00:29:59+00:00");
  assert.deepEqual(currentFloorShiftJobs(snapshot, company, operator, now), snapshot);
  assert.equal(currentFloorShiftJobs(snapshot, company, operator, now + 1000), null);
  assert.equal(currentFloorShiftJobs(snapshot, company, operator, Date.parse("2026-12-05T16:29:59Z")), null);
  assert.equal(currentFloorShiftJobs(snapshot, company, other, now), null);
  assert.equal(currentFloorShiftJobs(snapshot, other, operator, now), null);
  assert.equal(currentFloorShiftJobs({ ...snapshot, fetched_at: "2026-12-05T09:00:00Z" }, company, operator, now), null);
  assert.equal(currentFloorShiftJobs({ ...snapshot, shift: null }, company, operator, now), null);
  assert.equal(currentFloorShiftJobs({ ...snapshot, jobs: [{ job_number: "J-01" }] }, company, operator, now), null);
});

test("every floor station has both languages on its quick guide", () => {
  assert.deepEqual(Object.keys(stationGuides).sort(), [...STATIONS].sort());
  for (const [station, steps] of Object.entries(stationGuides)) {
    assert.equal(steps.length, 3, station);
    for (const { en, hi } of steps) {
      assert.match(en, /[A-Za-z]{3,}/);
      assert.match(hi, /\p{Script=Devanagari}/u);
    }
  }
  assert.match(stationGuideCheck.hi, /\p{Script=Devanagari}/u);
});

test("a station's saved work list is for that station, employee and shift only", () => {
  const work = { company_id: company, user_id: operator, station: "packing", fetched_at: snapshot.fetched_at, shift: snapshot.shift, total: 1,
    items: [{ kind: "packing", id: other, number: "PK-1", detail: "SO-1", place: "", status: "scheduled" }] };
  const now = Date.parse("2026-12-06T00:29:59Z");
  assert.deepEqual(currentFloorStationWork(work, "packing", company, operator, now), work);
  assert.equal(currentFloorStationWork(work, "gate", company, operator, now), null);
  assert.equal(currentFloorStationWork(work, "packing", company, other, now), null);
  assert.equal(currentFloorStationWork(work, "packing", company, operator, now + 1000), null);
});

test("every kind and status a station can show has a link and both languages", () => {
  const item = floorStationWorkSchema.shape.items.element.shape;
  for (const kind of item.kind.options) {
    assert.match(stationWorkHref({ kind, id: other }), /^\//);
    for (const language of ["en", "hi"]) assert.ok(FLOOR_MESSAGES[language][`sf.work.${kind}`], `${language} ${kind}`);
  }
  for (const status of item.status.options) for (const language of ["en", "hi"]) assert.ok(FLOOR_MESSAGES[language][`sf.workStatus.${status}`], `${language} ${status}`);
  assert.deepEqual([...floorStationWorkSchema.shape.station.options, "press"].sort(), [...STATIONS].sort());
});
