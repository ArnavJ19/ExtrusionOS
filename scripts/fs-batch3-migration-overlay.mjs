import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { combinedFiles, migrationText, root, development } from './fs-hosted-migration-overlay.mjs';

// Reuse the recorded hosted Batch 9 + FS foundation history, then append this
// batch. The overlay never writes either checkout's migration files.
const additions = [
  '20261117110000_fs_credential_acceptance_and_nitriding.sql',
  '20261117111000_fs_physical_billet_ledger.sql',
  '20261117112000_fs_canonical_lot_and_job_sources.sql',
  '20261117113000_fs_reference_validation.sql',
  '20261117114000_fs_entity_reference_registry.sql'
];
const files = [...combinedFiles, ...additions];
const paths = {};
for (const name of combinedFiles) {
  const candidate = join(root, 'supabase/migrations', name);
  const path = existsSync(candidate) ? candidate : join(development, 'supabase/migrations', name);
  if (readFileSync(path, 'utf8') !== migrationText(name)) throw Error(`The owning migration differs from the hosted-history overlay: ${name}`);
  paths[`migrations/${name}`] = path;
}
for (const name of additions) paths[`migrations/${name}`] = join(development, 'supabase/migrations', name);
paths['schema.sql'] = join(root, 'supabase/schema.sql'); paths['rls.sql'] = join(root, 'supabase/rls.sql');
const targets = new Set([root, development].map(base => pathToFileURL(join(base, 'scripts/lib/migration-chain-replay.mjs')).href));
registerHooks({ load(url, context, nextLoad) {
  if (!targets.has(url)) return nextLoad(url, context);
  const original = readFileSync(new URL(url), 'utf8');
  const declaration = /export const migrationFiles = \(\) => [^\n]+;/;
  if (!declaration.test(original) || !original.includes('readFileSync(new URL(file, supabaseDir), "utf8")')) throw Error('Inspect the migration replay source contract');
  return { format: 'module', shortCircuit: true, source: original
    .replace(declaration, `export const migrationFiles = () => ${JSON.stringify(files)};`)
    .replace('readFileSync(new URL(file, supabaseDir), "utf8")', `readFileSync((${JSON.stringify(paths)})[file], "utf8")`) };
} });
console.log(`Read-only combined overlay: ${combinedFiles.length} recorded baseline migrations + ${additions.length} FS batch 3 migrations`);
