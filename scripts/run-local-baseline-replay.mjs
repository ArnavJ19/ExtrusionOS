import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { assertLocalAcceptanceTarget, dockerExecutable, localAcceptanceContainer, localRows, localSql } from "./lib/local-acceptance-db.mjs";

assert.equal(process.argv.length, 3, "Usage: run-local-baseline-replay.mjs evidence-output.json");
assertLocalAcceptanceTarget();
assert.equal(localRows("select count(*)::int as count from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind='r'")[0].count, 0,
  "Capture the native Supabase baseline before installing business fixtures.");
assert.equal(localRows("select count(*)::int as count from pg_database where datname='extrusionos_full_replay'")[0].count, 0,
  "An existing replay database is preserved; inspect it before another attempt.");
const native = spawnSync(dockerExecutable, ["exec", localAcceptanceContainer, "pg_dump", "-U", "postgres", "--schema-only", "--no-publications", "--no-subscriptions", "postgres"], {
  encoding: "utf8", timeout: 60_000, maxBuffer: 32 * 1024 * 1024,
});
assert.equal(native.status, 0, native.stderr);
localSql("create database extrusionos_full_replay;");
localSql(native.stdout, "extrusionos_full_replay", "supabase_admin");

// These original files predate the numbered enterprise series. This is a
// candidate source order, not a claim about the missing historical execution ledger.
const preEnterprise = ["20260511_phase1_quote_engine.sql", "20260511_phase2_terminology_and_stages.sql",
  "20260512_phase1_rls_fixes.sql", "20260512_phase3_operational_depth.sql",
  "20260512_phase4_quality_dispatch.sql", "20260512_phase5_financials_analytics.sql", "20260512_audit_fixes.sql"];
const migrationRoot = new URL("../supabase/migrations/", import.meta.url);
const inventory = readdirSync(migrationRoot).filter((file) => file.endsWith(".sql")).sort();
const sources = ["supabase/schema.sql", "supabase/rls.sql", ...preEnterprise.map((name) => `supabase/migrations/${name}`),
  ...inventory.filter((name) => !preEnterprise.includes(name)).map((name) => `supabase/migrations/${name}`)];
const report = { status: "running", database: "extrusionos_full_replay", native_supabase_baseline: true,
  source_order: "candidate_prerequisites_then_filename_order", original_history_proven: false,
  files: [], failure: null };
for (const file of sources) {
  const sql = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const entry = { file, sha256: createHash("sha256").update(sql).digest("hex"), status: "pending" };
  report.files.push(entry);
  try {
    localSql(`begin;\n${sql}\ncommit;`, report.database);
    entry.status = "replayed";
  } catch (error) {
    entry.status = "failed";
    report.status = "blocked";
    report.failure = { file, message: error.message };
    break;
  }
}
if (report.status === "running") report.status = "replayed";
writeFileSync(resolve(process.argv[2]), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ status: report.status, files_replayed: report.files.filter((file) => file.status === "replayed").length,
  failure: report.failure, original_history_proven: false }, null, 2));
if (report.status !== "replayed") process.exitCode = 1;
