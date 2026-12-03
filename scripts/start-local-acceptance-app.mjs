import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertLocalAcceptanceTarget } from "./lib/local-acceptance-db.mjs";

assert.equal(process.argv.length, 3, "Usage: start-local-acceptance-app.mjs local-status.private.json");
assertLocalAcceptanceTarget();
const connection = JSON.parse(readFileSync(process.argv[2], "utf8"));
assert.equal(connection.API_URL, "http://127.0.0.1:55431");
const child = spawn(process.execPath, [fileURLToPath(import.meta.resolve("next/dist/bin/next")),
  "dev", "--hostname", "127.0.0.1", "--port", "3410"], {
  stdio: "inherit",
  env: { ...process.env, NEXT_DIST_DIR: ".next-acceptance", NODE_ENV: "development",
    NEXT_PUBLIC_SUPABASE_URL: connection.API_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: connection.ANON_KEY,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: connection.ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: connection.SERVICE_ROLE_KEY,
    RESEND_API_KEY: "", EMAIL_WEBHOOK_URL: "", EMAIL_WEBHOOK_SECRET: "", NVIDIA_API_KEY: "" },
});
child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
