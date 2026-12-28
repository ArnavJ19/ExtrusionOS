import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  COMPATIBILITY_FUNCTIONS, CONTINUITY_CAPABILITIES, CONTINUITY_SIGNAL_KEYS, RECOVERY_OBJECTIVES, backupRecordInput, continuityCommandSchema,
  drillMeetsObjectives, drillRecordInput, minutesBetween, orderContinuitySignals,
} from "../lib/continuity/continuity.ts";
import { needsSignIn } from "../lib/offline/queue.ts";
import { floorText } from "../lib/i18n/floor.ts";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";
import { decryptFile, encryptFile, generateKey, sha256File } from "../scripts/dr/archive.mjs";
import { authUsersCopy } from "../scripts/dr/lib.mjs";

// Phase 17 §52: the continuity contract, the encrypted archive format, the restore helpers, the offline sign-in and
// shared-device notices, and the owner/admin pages. Pure functions and static checks; no database, no network.
const read = (path) => readFileSync(path, "utf8");
const migration = read("supabase/migrations/20261216300000_phase17_business_continuity.sql");
const office = read("supabase/migrations/20261228100000_office_backup.sql");
const SECTION_52 = ["offline_capture", "durable_queue", "retry_safe_sync", "conflict_detection", "session_expiry", "shared_device",
  "recovery_reconciliation", "encrypted_backup", "file_backup", "off_provider", "restore_testing", "deployment_rollback",
  "compatibility_checks", "manual_recovery"];

test("P17 §52: every directive item has a capability entry whose evidence exists in the repository", () => {
  const keys = CONTINUITY_CAPABILITIES.map((c) => c.key);
  for (const key of SECTION_52) assert.ok(keys.includes(key), `${key} is covered`);
  assert.equal(new Set(keys).size, keys.length);
  for (const c of CONTINUITY_CAPABILITIES) {
    assert.ok(c.evidence.length > 0, `${c.key} names its evidence`);
    for (const path of c.evidence) assert.ok(existsSync(path), `${c.key}: ${path} exists`);
  }
  // Nothing that depends on a person or the hosting plan is presented as running in the system.
  for (const key of ["encrypted_backup", "file_backup", "off_provider", "restore_testing", "deployment_rollback", "manual_recovery"]) {
    assert.notEqual(CONTINUITY_CAPABILITIES.find((c) => c.key === key).state, "implemented", key);
  }
});

test("P17 §52: objectives are the approved 1 day / 8 h in both places and are met only by a confirmed restore within target", () => {
  assert.deepEqual(RECOVERY_OBJECTIVES, { rpo_minutes: 1440, rto_minutes: 480 });
  assert.match(office, /'rpo_minutes', 1440, 'rto_minutes', 480, 'status', 'approved'/);
  const base = { kind: "database_restore", outcome: "passed", review_decision: "confirmed", rpo_minutes: 12, rto_minutes: 95 };
  assert.equal(drillMeetsObjectives(base), true);
  assert.equal(drillMeetsObjectives({ ...base, review_decision: null }), false, "unreviewed");
  assert.equal(drillMeetsObjectives({ ...base, review_decision: "disputed" }), false);
  assert.equal(drillMeetsObjectives({ ...base, outcome: "partial" }), false);
  assert.equal(drillMeetsObjectives({ ...base, rpo_minutes: 1440.1 }), false);
  assert.equal(drillMeetsObjectives({ ...base, rto_minutes: 481 }), false);
  assert.equal(drillMeetsObjectives({ ...base, kind: "files_restore" }), false);
  assert.equal(minutesBetween("2026-12-15T10:00:00Z", "2026-12-15T11:05:30Z"), 65.5);
  for (const key of CONTINUITY_SIGNAL_KEYS) assert.ok((migration + office).includes(`'${key}'`) || ["database_backup", "files_backup"].includes(key), `${key} is produced by the migration`);
  assert.deepEqual(orderContinuitySignals([{ state: "ok" }, { state: "fail" }, { state: "warn" }]).map((s) => s.state), ["fail", "warn", "ok"]);
});

test("P17 §52: receipts never carry credentials, off-provider copies are encrypted with a checksum, drills are well formed", () => {
  const receipt = { kind: "database", taken_at: "2026-12-15T02:00:00+05:30", location_label: "Office NAS", off_provider: true, encryption: "aes-256-gcm", sha256: "b".repeat(64) };
  assert.equal(backupRecordInput.safeParse(receipt).success, true);
  for (const label of ["postgres://u:p@host/db", "https://acct.blob.core.windows.net/c?sig=xyz", "gdrive token=abc"]) {
    assert.equal(backupRecordInput.safeParse({ ...receipt, location_label: label }).success, false, label);
  }
  assert.equal(backupRecordInput.safeParse({ ...receipt, encryption: "provider_managed" }).success, false);
  assert.equal(backupRecordInput.safeParse({ ...receipt, sha256: undefined }).success, false);
  assert.equal(backupRecordInput.safeParse({ ...receipt, off_provider: false, encryption: "provider_managed", sha256: undefined }).success, true);
  const drill = { kind: "manual_factory", failure_at: "2026-12-15T10:00:00Z", started_at: "2026-12-15T10:05:00Z", finished_at: "2026-12-15T11:00:00Z", outcome: "passed", checks: [{ name: "Press register entered", passed: true }] };
  assert.equal(drillRecordInput.safeParse(drill).success, true);
  assert.equal(drillRecordInput.safeParse({ ...drill, checks: [] }).success, false);
  // The browser cannot choose which functions are checked: the server action supplies them.
  assert.equal(continuityCommandSchema.safeParse({ command: "status", payload: { required_functions: ["drop table orders"] } }).success, false);
  assert.match(read("lib/actions/continuity.ts"), /command === "status" \? \{ required_functions: \[\.\.\.COMPATIBILITY_FUNCTIONS\] \}/);
});

test("P17 §52: every function the compatibility check asks for is created by the migration chain", () => {
  const chain = readdirSync("supabase/migrations").map((f) => read(`supabase/migrations/${f}`)).join("\n") + read("supabase/full_schema_complete.sql");
  for (const name of COMPATIBILITY_FUNCTIONS) assert.match(chain, new RegExp(`function\\s+(public\\.)?"?${name}"?\\s*\\(`, "i"), name);
});

test("P17 §52: the archive is authenticated AES-256-GCM: round trip, tamper and wrong key are refused, no partial output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "p17-archive-"));
  try {
    const key = Buffer.from(generateKey(), "base64");
    const data = Buffer.from("orders,dispatches,invoices\n".repeat(20000));
    writeFileSync(join(dir, "in"), data);
    const receipt = await encryptFile(join(dir, "in"), join(dir, "a.enc"), key);
    assert.equal(receipt.sha256, await sha256File(join(dir, "a.enc")));
    assert.equal(receipt.size_bytes, readFileSync(join(dir, "a.enc")).length);
    assert.equal(readFileSync(join(dir, "a.enc")).subarray(0, 6).toString(), "EOSDR1");
    assert.equal(readFileSync(join(dir, "a.enc")).includes(Buffer.from("dispatches")), false, "no plain text in the archive");
    await decryptFile(join(dir, "a.enc"), join(dir, "out"), key);
    assert.ok(readFileSync(join(dir, "out")).equals(data));
    const changed = readFileSync(join(dir, "a.enc")); changed[changed.length - 40] ^= 1; writeFileSync(join(dir, "b.enc"), changed);
    await assert.rejects(decryptFile(join(dir, "b.enc"), join(dir, "b"), key), /authentication/);
    await assert.rejects(decryptFile(join(dir, "a.enc"), join(dir, "c"), Buffer.alloc(32, 7)), /authentication/);
    assert.equal(existsSync(join(dir, "b")) || existsSync(join(dir, "c")) || existsSync(join(dir, "b.partial")), false);
    // An empty storage object round-trips (header and tag only), and its tag is still checked.
    writeFileSync(join(dir, "empty"), Buffer.alloc(0));
    await encryptFile(join(dir, "empty"), join(dir, "e.enc"), key);
    assert.equal(readFileSync(join(dir, "e.enc")).length, 6 + 12 + 16);
    await decryptFile(join(dir, "e.enc"), join(dir, "e.out"), key);
    assert.equal(readFileSync(join(dir, "e.out")).length, 0);
    const emptyChanged = readFileSync(join(dir, "e.enc")); emptyChanged[emptyChanged.length - 1] ^= 1; writeFileSync(join(dir, "f.enc"), emptyChanged);
    await assert.rejects(decryptFile(join(dir, "f.enc"), join(dir, "f"), key), /authentication/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P17 §52 review: the manifest and the dump read one exported snapshot", () => {
  const backup = readFileSync(new URL("../scripts/dr/backup-database.mjs", import.meta.url), "utf8");
  const lib = readFileSync(new URL("../scripts/dr/lib.mjs", import.meta.url), "utf8");
  assert.match(lib, /pg_export_snapshot\(\)/);
  assert.match(lib, /set transaction snapshot/);
  assert.match(backup, /--snapshot=\$\{held\.id\}/);
  assert.match(backup, /snapshot\(url, held\.id\)/);
});

test("P17 §52: the restore keeps sign-in identities byte-for-byte in the columns the drill database has", () => {
  const dump = 'SET x = 1;\nCOPY auth.users (instance_id, id, aud, email, raw_app_meta_data, raw_user_meta_data, created_at) FROM stdin;\n'
    + '\\N\tbd000000-0000-4000-8000-000000000010\tauthenticated\towner@omalco.test\t{"provider":"email"}\t{"name":"A \\\\ B"}\t2026-12-01 10:00:00+00\n\\.\n\n';
  const out = authUsersCopy(dump);
  assert.equal(out.rows, 1);
  assert.equal(out.sql, 'COPY auth.users (id, email, raw_user_meta_data, raw_app_meta_data, created_at) FROM stdin;\n'
    + 'bd000000-0000-4000-8000-000000000010\towner@omalco.test\t{"name":"A \\\\ B"}\t{"provider":"email"}\t2026-12-01 10:00:00+00\n\\.\n');
  assert.equal(authUsersCopy('COPY auth.users (id, email) FROM stdin;\n\\.\n').rows, 0);
  assert.equal(authUsersCopy("no users here"), null);
});

test("P17 §52: an expired sign-in keeps entries queued and says so; other employees' entries are counted, never shown", () => {
  assert.equal(needsSignIn([{ state: "pending", message: "The request could not be completed. Check your session and retry." }]), true);
  assert.equal(needsSignIn([{ state: "pending", message: "Waiting for a connection." }]), false);
  assert.equal(needsSignIn([{ state: "conflict", message: "Check your session and retry." }]), false);
  for (const lang of ["en", "hi"]) {
    const t = floorText(lang);
    assert.ok(t("of.signIn", { place: "phone" }).length > 20 && t("of.others", { n: 2, place: "phone" }).includes("2"), lang);
  }
  const queue = read("lib/offline/queue.ts");
  assert.match(queue, /export async function countOtherOwners\(owner: string\): Promise<number>/);
  assert.match(read("components/modules/offline/offline-core.tsx"), /queue\.others \?/);
});

test("P17 §52: the continuity pages are owner/admin only; backups are never committed", () => {
  for (const path of ["/settings/continuity", "/settings/continuity/backups", "/settings/continuity/drills"]) {
    assert.ok(existsSync(`app/(dashboard)${path}/page.tsx`), `${path} exists`);
    assert.equal(hasRouteAccess(path, "owner"), true);
    assert.equal(hasRouteAccess(path, "admin"), true);
    for (const role of ["sales", "accounts", "production", "viewer"]) assert.equal(hasRouteAccess(path, role), false, `${role} ${path}`);
    assert.match(read(`app/(dashboard)${path}/page.tsx`), /context\.dealerId \|\| !\(CONTINUITY_ROLES/);
  }
  assert.match(read("lib/actions/continuity.ts"), /context\.dealerId \|\| !\(CONTINUITY_ROLES/);
  assert.match(read(".gitignore"), /^dr-backups\/$/m);
  for (const script of ["backup-database.mjs", "backup-storage.mjs", "restore-drill.mjs"]) {
    const source = read(`scripts/dr/${script}`);
    assert.doesNotMatch(source, /console\.\w+\([^\n]*(process\.env\.|\$\{(key|service|url)\})/, `${script} never prints a key or connection string`);
  }
  assert.match(read("scripts/dr/restore-drill.mjs"), /localUrl\(process\.env\.EOS_RESTORE_DATABASE_URL/);
});

test("P17 §52 review: list commands accept search and order, and a page of at most 50", async () => {
  const { continuityCommandSchema } = await import("../lib/continuity/continuity.ts");
  assert.equal(continuityCommandSchema.safeParse({ command: "backups", payload: { search: "nas", sort: "largest", limit: 50 } }).success, true);
  assert.equal(continuityCommandSchema.safeParse({ command: "backups", payload: { limit: 51 } }).success, false);
  assert.equal(continuityCommandSchema.safeParse({ command: "drills", payload: { sort: "largest" } }).success, false);
  assert.equal(continuityCommandSchema.safeParse({ command: "drills", payload: { search: "x".repeat(81) } }).success, false);
});

