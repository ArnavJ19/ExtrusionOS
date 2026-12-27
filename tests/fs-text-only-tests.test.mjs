// FS-108: a test that only matches source text passes while the feature is broken. Every test must run the code, the
// database or the screen.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";

const RUNS_CODE = /require\(["'`]\.\.\/|from ["']\.\.\/(lib|components|app|scripts|types|proxy)|import\(["'`]\.\.\/|Fixture\(|replayMigrationChain|spawnSync|execFile|new PGlite|createMigration|runInNewContext|chromium/;
const READS_SOURCE = /readFileSync|readFile\(/;

test("no test checks source text alone", () => {
  const found = globSync("tests/*.test.mjs").map(file => file.replaceAll("\\", "/")).filter(file => {
    const text = readFileSync(file, "utf8");
    return READS_SOURCE.test(text) && !RUNS_CODE.test(text);
  });
  assert.deepEqual(found, [], "write a test that runs the feature");
});
