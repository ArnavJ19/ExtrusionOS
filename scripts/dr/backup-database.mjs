// Phase 17 (§52): encrypted database backup.
//
//   DR_BACKUP_KEY=<base64> SUPABASE_DB_URL=<connection string> node scripts/dr/backup-database.mjs --out <folder>
//
// pg_dump's output is encrypted as it streams (AES-256-GCM, scripts/dr/archive.mjs), so no plain copy of the
// database is written to disk. Beside the archive goes a manifest (row counts, newest record, migration count,
// checksum; no business data) that the restore drill compares against. Copy both files to the off-provider place
// named in the runbook, then record the printed receipt on /settings/continuity/backups.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { encryptStream, readKey, stamp } from "./archive.mjs";
import { args, holdSnapshot, program, snapshot, start } from "./lib.mjs";

const opt = args();
const envName = typeof opt["db-url-env"] === "string" ? opt["db-url-env"] : "SUPABASE_DB_URL";
const url = process.env[envName];
const out = resolve(typeof opt.out === "string" ? opt.out : "dr-backups");
const schemas = (process.env.DR_DUMP_SCHEMAS ?? "public,private,auth,storage,supabase_migrations").split(",").map((s) => s.trim()).filter(Boolean);

if (!url) { console.error(`Set ${envName} to the database connection string (it is read from the environment, never from the command line).`); process.exit(2); }
const key = readKey();
if (!existsSync(out)) mkdirSync(out, { recursive: true });

const takenAt = new Date();
const base = `extrusionos-db-${stamp(takenAt)}`;
// The manifest and the dump read one exported snapshot, so writes committed meanwhile are in neither or in both.
const held = await holdSnapshot(url);
let before, receipt;
const dump = (() => {
  try {
    before = { ...snapshot(url, held.id), snapshot: "exported" };
    return start("pg_dump", ["--format=custom", "--compress=6", "--no-password", `--snapshot=${held.id}`, ...schemas.flatMap((s) => ["--schema", s]), "--dbname", url]);
  } catch (error) { held.release(); throw error; }
})();
try {
  receipt = await encryptStream(dump.stdout, join(out, `${base}.dump.enc`), key);
} finally {
  const code = await dump.done;
  await held.release();
  if (code !== 0) {
    console.error(`pg_dump (${program("pg_dump")}) failed with ${code}: ${dump.stderrText.split("\n").filter(Boolean).slice(-3).join(" | ")}`);
    process.exit(1);
  }
}
const manifest = { format: "extrusionos-dr-1", kind: "database", taken_at: takenAt.toISOString(), finished_at: new Date().toISOString(),
  schemas, archive: `${base}.dump.enc`, encryption: "aes-256-gcm", sha256: receipt.sha256, size_bytes: receipt.size_bytes, source: before };
writeFileSync(join(out, `${base}.manifest.json`), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });

console.log(JSON.stringify({ receipt: { kind: "database", taken_at: manifest.taken_at, encryption: "aes-256-gcm", sha256: receipt.sha256,
  size_bytes: receipt.size_bytes, tool: "backup-database.mjs" }, archive: join(out, manifest.archive), manifest: join(out, `${base}.manifest.json`),
  next: "Copy both files off-provider, then record the receipt on /settings/continuity/backups." }, null, 2));
