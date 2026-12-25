// The Reports & Documents Centre in the real app, on a replayed local database with synthetic records only.
// Usage: node --no-warnings --experimental-strip-types scripts/reports-documents-preview.mjs [--webpack]
// Prints one JSON line when ready. Sign in with a session cookie from scripts/lib/local-supabase.mjs.
import { spawn } from "node:child_process";
import { createBatch4Fixture, ids } from "./lib/fs-batch4-fixture.mjs";
import { startLocalSupabase } from "./lib/local-supabase.mjs";
import { seedDocuments } from "./lib/reports-documents-seed.mjs";

const port = Number(process.env.DOCUMENTS_APP_PORT ?? 4199), apiPort = port + 1000;
const f = await createBatch4Fixture(), today = (await f.db.query("select private.business_today()::text d")).rows[0].d;
await f.start();
const seeded = await seedDocuments(f, today);
await f.db.exec("reset role; commit");
const api = await startLocalSupabase({ db: f.db, port: apiPort, log: (...x) => console.error("[local database]", ...x) });
const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", process.argv.includes("--start") ? "start" : "dev", ...(process.argv.includes("--webpack") ? ["--webpack"] : []), "-p", String(port), "-H", "127.0.0.1"], { stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: api.url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic-key", SUPABASE_SERVICE_ROLE_KEY: "synthetic-key", NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${port}`, NEXT_TELEMETRY_DISABLED: "1" } });
console.log(JSON.stringify({ base: `http://127.0.0.1:${port}`, port, ids, seeded, today }));
const stop = async () => { app.kill(); await api.close(); await f.close(); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop); app.on("exit", stop);
