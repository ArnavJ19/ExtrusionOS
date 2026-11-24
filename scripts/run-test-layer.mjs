import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectTestLayers, testLayers } from "./lib/test-layers.mjs";

const layer = process.argv[2];
if (layer !== "all" && !testLayers.includes(layer)) throw Error(`Choose a test layer: all, ${testLayers.join(", ")}`);
const root = fileURLToPath(new URL("../", import.meta.url));
const groups = collectTestLayers(root);
const files = layer === "all" ? Object.values(groups).flat().sort() : groups[layer];
if (!files.length) throw Error(`No ${layer} tests matched the repository test entry points`);
console.log(`Running ${files.length} ${layer} test files`);
const env = { ...process.env };
delete env.EXTRUSIONOS_TEST_MIGRATION_TEMPLATE;
const scratch = layer !== "unit" ? mkdtempSync(join(tmpdir(), "extrusionos-migration-tests-")) : null;
try {
  if (scratch) {
    const { buildMigrationTestTemplate } = await import("./lib/migration-chain-replay.mjs");
    env.EXTRUSIONOS_TEST_MIGRATION_TEMPLATE = join(scratch, "schema.tar.gz");
    await buildMigrationTestTemplate(env.EXTRUSIONOS_TEST_MIGRATION_TEMPLATE);
  }
  const args = ["--no-warnings", "--test", "--experimental-strip-types", "--test-concurrency=2", ...files];
  const run = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit", env });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} finally {
  if (scratch) {
    rmSync(join(scratch, "schema.tar.gz"), { force: true });
    rmSync(join(scratch, "schema.tar.gz.sha256"), { force: true });
    rmdirSync(scratch);
  }
}
