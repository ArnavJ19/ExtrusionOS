import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { maintenanceChargePaise, maintenanceSpareAmount, maintenanceSpareThousandths } from "../lib/calculations/maintenance-amounts.ts";
import { collectTestLayers, testLayers } from "../scripts/lib/test-layers.mjs";

test("FS-133 maintenance values match the NUMERIC paise and quantity contracts", () => {
  assert.equal(maintenanceChargePaise("1.005"), 101);
  assert.equal(maintenanceChargePaise(".004"), 0);
  assert.equal(maintenanceChargePaise("9999999999.995"), null);
  assert.equal(maintenanceSpareThousandths("1.2340"), 1234);
  assert.equal(maintenanceSpareThousandths("1.2341"), null);
  assert.equal(maintenanceSpareAmount("1.5", 2.67), 4.01);
  assert.equal(maintenanceSpareAmount("0.5", 0.01), 0.01);
  assert.equal(maintenanceSpareAmount("999999999.999", 9999999999.99), null);
  for (const invalid of ["-0.01", "Infinity", "1e3", "1,500"]) {
    assert.equal(maintenanceChargePaise(invalid), null);
    assert.equal(maintenanceSpareThousandths(invalid), null);
  }
});

test("FS-108 all full-suite files appear in exactly one independent test layer", () => {
  const cwd = fileURLToPath(new URL("../", import.meta.url));
  const expected = globSync(["tests/*.test.mjs", "lib/systems-configurator/__tests__/*.test.ts"], { cwd })
    .map(file => file.replaceAll("\\", "/")).sort();
  const layers = collectTestLayers(cwd);
  assert.deepEqual(testLayers.flatMap(layer => layers[layer]).sort(), expected);
  assert.ok(layers.unit.includes("tests/fs-batch5-unit.test.mjs"));
  assert.ok(layers.unit.includes("tests/fs-batch4.test.mjs"));
  assert.ok(layers.database.includes("tests/fs-batch4-sql.test.mjs"));
  assert.ok(layers.database.includes("tests/fs-batch5-replay.test.mjs"));
  assert.ok(layers.browser.includes("tests/fs-batch4-browser.test.mjs"));
});
