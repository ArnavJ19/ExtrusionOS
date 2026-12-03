import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertLocalAcceptanceTarget, localAcceptanceProject } from "./lib/local-acceptance-db.mjs";

assert.equal(process.argv.length, 4, "Usage: run-local-staging-smoke.mjs status.private.json fixtures.private.json");
assertLocalAcceptanceTarget();
const connection = JSON.parse(readFileSync(process.argv[2], "utf8"));
const fixtures = JSON.parse(readFileSync(process.argv[3], "utf8"));
assert.equal(connection.API_URL, "http://127.0.0.1:55431");
assert.equal(fixtures.project, localAcceptanceProject);
const primary = fixtures.users.owner_a, secondary = fixtures.users.admin_a;
const child = spawn(process.execPath, ["--no-warnings", "--experimental-strip-types",
  fileURLToPath(new URL("./run-staging-e2e.ts", import.meta.url))], {
  stdio: "inherit",
  env: { ...process.env, E2E_STAGING_TARGET: "local", E2E_STAGING_ENABLED: "true",
    E2E_STAGING_MUTATION_CONFIRM: "seed-isolated-staging-fixtures", E2E_STAGING_ALLOW_SKIP: "false",
    E2E_STAGING_BASE_URL: "http://127.0.0.1:3410", E2E_STAGING_SUPABASE_URL: connection.API_URL,
    E2E_STAGING_PROJECT_REF: localAcceptanceProject, E2E_STAGING_SUPABASE_SERVICE_ROLE_KEY: connection.SERVICE_ROLE_KEY,
    E2E_STAGING_PRIMARY_EMAIL: primary.email, E2E_STAGING_PRIMARY_PASSWORD: primary.password,
    E2E_STAGING_SECONDARY_EMAIL: secondary.email, E2E_STAGING_SECONDARY_PASSWORD: secondary.password,
    E2E_STAGING_CREDIT_DISPATCH_ID: fixtures.returnedDispatchId || "" },
});
child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
