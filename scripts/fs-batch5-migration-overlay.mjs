import { registerHooks } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { combinedFiles, development, migrationText, root } from "./fs-hosted-migration-overlay.mjs";

// Overlay the recorded hosted Phase 4 order and the local FABLE stages.
// Both checkouts keep their original migration files and names.
const hostedPhase4 = [
  "20261117100000_autopilot_batch_10.sql",
  "20261118100000_fs_phase4_promises_otif.sql",
  "20261118110000_fs_phase4_finance_outlook.sql",
  "20261118120000_fs_phase4_planning_cockpit.sql",
  "20261118130000_fs_phase4_completion.sql"
];
const localStages = readdirSync(join(development, "supabase", "migrations"))
  .filter(name => /^2026111711[0-4]\d{3}_fs_.*\.sql$|_fs_batch[456]_.*\.sql$|^20261123\d{6}_fs_(?:production_line_(?:output|handoffs)|shared_dispatch_release|physical_billet_laboratory|purchased_billet_receipt|counted_billet_cutover|physical_billet_stock_readers|billet_batch_history)\.sql$/.test(name)).sort();
const files = [...combinedFiles, ...hostedPhase4, ...localStages];
const sources = {};
for (const name of combinedFiles) {
  const paths = [root, development].map(base => join(base, "supabase", "migrations", name));
  const source = paths.find(path => existsSync(path) && readFileSync(path, "utf8") === migrationText(name));
  if (!source) throw Error(`The recorded source file changed: ${name}`);
  sources[`migrations/${name}`] = source;
}
for (const name of hostedPhase4) sources[`migrations/${name}`] = join(root, "supabase", "migrations", name);
for (const name of localStages) sources[`migrations/${name}`] = join(development, "supabase", "migrations", name);
sources["schema.sql"] = join(root, "supabase", "schema.sql");
sources["rls.sql"] = join(root, "supabase", "rls.sql");
const target = pathToFileURL(join(development, "scripts/lib/migration-chain-replay.mjs")).href;
registerHooks({ load(url, context, nextLoad) {
  if (url !== target) return nextLoad(url, context);
  const code = readFileSync(new URL(url), "utf8");
  const declaration = /export const migrationFiles = \(\) => [^\n]+;/;
  const reader = 'readFileSync(new URL(file, supabaseDir), "utf8")';
  if (!declaration.test(code) || !code.includes(reader)) throw Error("The migration replay source has changed. Inspect the overlay.");
  return { format: "module", shortCircuit: true,
    source: code.replace(declaration, `export const migrationFiles = () => ${JSON.stringify(files)};`)
      .replace(reader, `readFileSync((${JSON.stringify(sources)})[file], "utf8")`) };
} });
console.log(`Recorded combined history: ${files.length} migrations, including ${localStages.length} local stages.`);
