// Phase 17 (§52): database restore drill.
//
//   DR_BACKUP_KEY=<base64> EOS_RESTORE_DATABASE_URL=postgresql://postgres@localhost:5432/restore_drill \
//     node scripts/dr/restore-drill.mjs --archive <file.dump.enc> [--manifest <file.manifest.json>] [--failure-at <ISO time>]
//
// Restores an encrypted backup into an EMPTY database on this machine (never a shared one), then checks it: the
// checksum, restore errors, every public table, the migration ledger, row counts against the manifest, row-level
// security, and that a staff sign-in reads its company's orders through the policies. It prints the drill receipt
// with the measured data loss (RPO = failure moment minus the newest record restored) and downtime (RTO = recovery
// start to checks finished). Record it on /settings/continuity/drills; a second person confirms it there.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptFile, readKey, sha256File } from "./archive.mjs";
import { args, authUsersCopy, localUrl, psql, snapshot, start } from "./lib.mjs";
import { postgresPlatform } from "../lib/migration-chain-replay.mjs";

const opt = args();
const archive = typeof opt.archive === "string" ? opt.archive : null;
if (!archive || !existsSync(archive)) { console.error("Give --archive <file.dump.enc>."); process.exit(2); }
const manifestPath = typeof opt.manifest === "string" ? opt.manifest : archive.replace(/\.dump\.enc$/, ".manifest.json");
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : null;
const target = localUrl(process.env.EOS_RESTORE_DATABASE_URL, "EOS_RESTORE_DATABASE_URL");
const failureAt = typeof opt["failure-at"] === "string" ? new Date(opt["failure-at"]) : new Date();
if (Number.isNaN(failureAt.getTime())) { console.error("--failure-at must be an ISO time."); process.exit(2); }
const key = readKey();

const startedAt = new Date();
const checks = [];
const check = (name, passed, detail) => { checks.push({ name, passed: Boolean(passed) }); console.error(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`); };

async function run(name, argv, input) {
  const child = start(name, argv);
  let stdout = ""; child.stdout.on("data", (d) => { stdout += d; });
  if (input !== undefined) { child.stdin?.end(input); }
  const code = await child.done;
  return { code, stdout, stderr: child.stderrText };
}

const plain = join(tmpdir(), `extrusionos-restore-${process.pid}-${Date.now()}.dump`);
let outcome = "failed", after = null;
try {
  const sha = await sha256File(archive);
  check("Archive checksum matches the backup receipt", !manifest || sha === manifest.sha256, manifest ? undefined : "no manifest beside the archive");

  if (psql(target, "select to_regclass('public.companies') is null") !== "t") throw new Error("EOS_RESTORE_DATABASE_URL is not empty; create a fresh database for the drill.");
  await decryptFile(archive, plain, key);
  check("Archive decrypts and authenticates with the key", true);

  // Platform: roles, auth and storage stand-ins, and the extensions the backup uses (where this server has them).
  psql(target, postgresPlatform.replace(/create role [a-z_]+(?: [a-z]+)*;/g, (s) => `do $r$ begin ${s} exception when duplicate_object then null; end $r$;`)
    + "\ncreate schema if not exists supabase_migrations;");
  // pg_restore --schema restores the objects in a schema but not the schema itself; private comes from the platform.
  const listing = await run("pg_restore", ["--list", plain]);
  // Extensions sit outside the dumped schemas, so the manifest lists what the source had installed.
  const extensions = [...new Set([...(manifest?.source?.extensions ?? []), ...[...listing.stdout.matchAll(/ EXTENSION - ([a-z0-9_-]+)/g)].map((m) => m[1])])];
  const missing = [];
  for (const ext of extensions) {
    try { psql(target, `create extension if not exists "${ext}" schema extensions`); } catch { missing.push(ext); }
  }

  const users = await run("pg_restore", ["--data-only", "--schema", "auth", "--table", "users", "--file", "-", plain]);
  const copy = authUsersCopy(users.stdout);
  if (copy) psql(target, copy.sql);
  check("Sign-in identities restored", copy !== null, copy ? `${copy.rows} users` : "auth.users not in the backup");

  const restore = await run("pg_restore", ["--no-owner", "--schema", "public", "--schema", "private", "--schema", "supabase_migrations", "--dbname", target, plain]);
  const errors = restore.stderr.split("\n").filter((l) => /pg_restore: error:/.test(l));
  check("Restore completed without errors", errors.length === 0, errors.length ? `${errors.length} error(s): ${errors.slice(0, 3).join(" | ")}${missing.length ? `; extensions unavailable here: ${missing.join(", ")}` : ""}` : undefined);

  after = snapshot(target);
  const source = manifest?.source;
  check("Every public table restored", !source || after.public_tables === source.public_tables, source ? `${after.public_tables} of ${source.public_tables}` : undefined);
  check("Migration ledger complete", !source || after.migrations === source.migrations, source ? `${after.migrations} of ${source.migrations}` : undefined);
  const drift = source ? Object.entries(source.tables ?? {}).filter(([t, v]) => v.rows !== null && after.tables?.[t]?.rows !== v.rows)
    .map(([t, v]) => `${t} ${after.tables?.[t]?.rows ?? "missing"}/${v.rows}`) : [];
  check("Row counts match the backup for the key business tables", drift.length === 0, drift.join(", ") || undefined);
  const bare = Number(psql(target, "select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r','p') and not relrowsecurity"));
  check("Row-level security on every public table", bare === 0, bare ? `${bare} without` : undefined);
  const owner = psql(target, "select coalesce((select id::text from public.app_users where role = 'owner' and coalesce(is_active, true) order by created_at limit 1), '')");
  if (owner) {
    const seen = psql(target, `begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${owner}', true);
      select count(*) from public.orders; rollback;`).split("\n").filter(Boolean).at(-1);
    const all = psql(target, `select count(*) from public.orders o join public.app_users u on u.company_id = o.company_id where u.id = '${owner}'`);
    check("Owner sign-in reads the company's orders through row-level security", seen === all, `${seen} of ${all}`);
  } else check("Owner sign-in reads the company's orders through row-level security", false, "no active owner in the backup");

  outcome = checks.every((c) => c.passed) ? "passed" : checks.some((c) => c.passed) ? "partial" : "failed";
} catch (error) {
  check("Restore drill ran to the end", false, error.message);
  outcome = "failed";
} finally {
  rmSync(plain, { force: true });
  rmSync(`${plain}.partial`, { force: true });
}

const finishedAt = new Date();
const recoveredDataAt = after?.newest_record_at ? new Date(after.newest_record_at) : null;
const minutes = (a, b) => Math.round(((b - a) / 60000) * 10) / 10;
console.log(JSON.stringify({ drill: { kind: "database_restore", failure_at: failureAt.toISOString(),
  recovered_data_at: recoveredDataAt && recoveredDataAt <= failureAt ? recoveredDataAt.toISOString() : null,
  started_at: startedAt.toISOString(), finished_at: finishedAt.toISOString(), outcome, checks },
  measured: { rpo_minutes: recoveredDataAt ? minutes(recoveredDataAt, failureAt) : null, rto_minutes: minutes(startedAt, finishedAt) },
  next: "Record this drill on /settings/continuity/drills with the backup it restored; a second person confirms it." }, null, 2));
process.exitCode = outcome === "passed" ? 0 : 1;
