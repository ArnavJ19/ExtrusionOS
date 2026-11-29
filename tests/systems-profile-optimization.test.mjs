import test from "node:test";
import assert from "node:assert/strict";

test("physical offcuts are exhausted once across mixed stock lengths and included in waste", () => {
  const result = optimizeProfileCuts([
    { profileCode: "A", profileName: "Track", componentRole: "top", cutLengthMm: 1400, quantity: 1, stockLengthMm: 6000 },
    { profileCode: "A", profileName: "Track", componentRole: "side", cutLengthMm: 1400, quantity: 1, stockLengthMm: 5800 }
  ], { stockLengthMm: 6000, sawKerfMm: 3, minimumReusableLeftoverMm: 300 }, [
    { profileCode: "A", lengthMm: 1600, pieces: 1, reference: "R-01", kind: "offcut", location: "Rack A" },
    { profileCode: "A", lengthMm: 1700, pieces: 1, reference: "B-01", kind: "stock", location: "Rack B" },
    { profileCode: "B", lengthMm: 1500, pieces: 15, reference: "Wrong profile", kind: "offcut", location: null }
  ]);
  assert.deepEqual(result.profiles.flatMap((profile) => profile.bars.map((bar) => bar.source?.reference)), ["R-01", "B-01"]);
  assert.equal(result.totalWasteMm, 200);
  assert.equal(result.wastePercent, 6.061);
});
import { optimizeProfileCuts } from "../lib/systems-configurator/profile-optimization.ts";

test("first-fit decreasing optimizes cuts by profile code", () => {
  const result = optimizeProfileCuts([
    { profileCode: "SL-2001", profileName: "Sliding Frame", componentRole: "outer_frame_top", cutLengthMm: 2100, quantity: 2 },
    { profileCode: "SL-2001", profileName: "Sliding Frame", componentRole: "outer_frame_left", cutLengthMm: 1500, quantity: 2 },
    { profileCode: "SL-2001", profileName: "Sliding Frame", componentRole: "mullion", cutLengthMm: 1200, quantity: 2 },
    { profileCode: "SH-3001", profileName: "Shutter", componentRole: "shutter_vertical", cutLengthMm: 1000, quantity: 3 }
  ], { stockLengthMm: 6000, sawKerfMm: 3, minimumReusableLeftoverMm: 300 });

  assert.equal(result.totalStockBars > 0, true);
  assert.equal(result.profiles.length, 2);
  assert.equal(result.profiles[0].profileCode, "SH-3001");
  assert.equal(result.profiles[1].profileCode, "SL-2001");
  assert.equal(result.profiles[1].bars[0].cuts[0].cutLengthMm, 2100);
  assert.equal(result.wastePercent >= 0, true);
});

test("optimization accounts for saw kerf and reusable leftovers", () => {
  const result = optimizeProfileCuts([
    { profileCode: "A", profileName: "A", componentRole: "test", cutLengthMm: 2000, quantity: 2 }
  ], { stockLengthMm: 5000, sawKerfMm: 5, minimumReusableLeftoverMm: 300 });

  assert.equal(result.profiles[0].totalStockBars, 1);
  assert.equal(result.profiles[0].bars[0].usedLengthMm, 4005);
  assert.equal(result.profiles[0].bars[0].wasteMm, 5);
  assert.equal(result.totalUsedLengthMm, 4000);
  assert.equal(result.totalWasteMm, 5);
  assert.deepEqual(result.profiles[0].reusableLeftoversMm, [995]);
});

test("optimization warns when a cut exceeds stock length", () => {
  const result = optimizeProfileCuts([
    { profileCode: "A", profileName: "A", componentRole: "test", cutLengthMm: 6100, quantity: 1 }
  ], { stockLengthMm: 6000, sawKerfMm: 3, minimumReusableLeftoverMm: 300 });

  assert.equal(result.warnings.length, 1);
  assert.equal(result.totalStockBars, 0);
  assert.equal(result.profiles[0].unplacedCuts.length, 1);
  assert.match(result.warnings[0], /exceeds stock length/);
});
