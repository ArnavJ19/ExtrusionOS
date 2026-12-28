import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { authenticateFile, encryptStream, generateKey, stamp } from "../scripts/dr/archive.mjs";
import { copyBackup, listBackups, matchesReceipt, noLongerNeeded, receiptOf, removeBackup } from "../scripts/dr/copies.mjs";
import { connectionEnv } from "../scripts/dr/lib.mjs";
import { DEFAULT_KEEP, readConfig, scrub } from "../scripts/dr/nightly.mjs";
import { FOLDER, copyToDrive } from "../scripts/dr/pen-drive.mjs";

// FS-45: the parts of the office backup that run without a database: which copies are kept, checked copying, the pen
// drive copy, and that passwords never reach the command line or the log.
const key = Buffer.from(generateKey(), "base64");
const at = (iso) => ({ at: new Date(iso) });

async function folder(run) {
  const dir = mkdtempSync(join(tmpdir(), "office-backup-"));
  try { return await run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Writes a backup the way the backup scripts do. */
async function make(dir, kind, date, text = "orders") {
  mkdirSync(dir, { recursive: true });
  if (kind === "database") {
    const base = `extrusionos-db-${stamp(date)}`, sealed = await encryptStream(Readable.from([Buffer.from(text)]), join(dir, `${base}.dump.enc`), key);
    writeFileSync(join(dir, `${base}.manifest.json`), JSON.stringify({ taken_at: date.toISOString(), ...sealed }));
  } else {
    const home = join(dir, `extrusionos-files-${stamp(date)}`); mkdirSync(join(home, "objects"), { recursive: true });
    const objects = [];
    for (const file of ["000001.enc", "000002.enc"]) objects.push({ file, encrypted_sha256: (await encryptStream(Readable.from([Buffer.from(text + file)]), join(home, "objects", file), key)).sha256 });
    const sealed = await encryptStream(Readable.from([Buffer.from(JSON.stringify({ objects }))]), join(home, "manifest.json.enc"), key);
    writeFileSync(join(home, "RECEIPT.json"), JSON.stringify({ kind: "files", taken_at: date.toISOString(), sha256: sealed.sha256, objects: 2 }));
  }
  return listBackups(dir, kind)[0];
}

test("FS-45: the last 14 days, 8 weeks and 12 months are kept, and the newest copy always is", () => {
  const nights = Array.from({ length: 500 }, (_, n) => at(new Date(Date.UTC(2026, 11, 28, 16, 30) - n * 86_400_000).toISOString()));
  const removed = new Set(noLongerNeeded(nights, DEFAULT_KEEP.database)), kept = nights.filter((x) => !removed.has(x));
  assert.ok(nights.slice(0, 14).every((x) => !removed.has(x)), "every one of the last 14 days");
  assert.ok(kept.length >= 14 + 6 + 10 && kept.length <= 14 + 8 + 12, `${kept.length} kept`);
  const months = new Set(kept.map((x) => x.at.toISOString().slice(0, 7)));
  assert.ok(months.size >= 12, "a copy from each of the last 12 months");
  assert.deepEqual(noLongerNeeded([at("2020-01-01T00:00:00Z")], { daily: 0, weekly: 0, monthly: 0 }), [], "a single old backup is never removed");
  // Two runs on one India day (20:00 and 23:30 IST): only the later is kept as that day's copy.
  const late = at("2026-12-28T18:00:00Z"), early = at("2026-12-28T14:30:00Z");
  assert.deepEqual(noLongerNeeded([early, late], { daily: 5, weekly: 0, monthly: 0 }), [early]);
});

test("FS-45: only complete backups with our exact names are listed or removed", async () => folder(async (dir) => {
  await make(dir, "database", new Date("2026-12-27T16:30:00Z")); await make(dir, "files", new Date("2026-12-27T16:31:00Z"));
  writeFileSync(join(dir, "extrusionos-db-20261226T163000Z.dump.enc"), "no manifest beside it");
  writeFileSync(join(dir, "family photos.zip"), "keep me"); mkdirSync(join(dir, "extrusionos-files-old"));
  assert.equal(listBackups(dir, "database").length, 1); assert.equal(listBackups(dir, "files").length, 1);
  for (const kind of ["database", "files"]) listBackups(dir, kind).forEach(removeBackup);
  assert.deepEqual(readdirSync(dir).sort(), ["extrusionos-db-20261226T163000Z.dump.enc", "extrusionos-files-old", "family photos.zip"]);
  assert.deepEqual(listBackups(join(dir, "nowhere"), "database"), []);
}));

test("FS-45: a copy is read back; a changed copy is replaced and an unfinished one is never listed", async () => folder(async (dir) => {
  const from = join(dir, "local"), to = join(dir, "drive");
  for (const kind of ["database", "files"]) {
    const backup = await make(from, kind, new Date("2026-12-28T16:30:00Z"));
    await copyBackup(backup, to);
    const copy = listBackups(to, kind)[0];
    assert.equal(await matchesReceipt(copy, key), true);
    assert.deepEqual(receiptOf(copy), receiptOf(backup));
    const file = kind === "database" ? join(to, copy.parts[0]) : join(to, copy.parts[0], "manifest.json.enc");
    writeFileSync(file, "damaged");
    assert.equal(await matchesReceipt(copy, key), false);
    await copyBackup(backup, to);
    assert.equal(await matchesReceipt(listBackups(to, kind)[0], key), true, "copied again over the damaged one");
  }
  assert.equal(readdirSync(to).some((name) => name.endsWith(".partial")), false);
}));

test("FS-45: the nightly check reads an archive fully and refuses a changed byte or another key", async () => folder(async (dir) => {
  const backup = await make(dir, "database", new Date("2026-12-28T16:30:00Z"), "x".repeat(300_000)), file = join(dir, backup.parts[0]);
  await authenticateFile(file, key);
  await assert.rejects(authenticateFile(file, Buffer.alloc(32, 1)), /authentication/);
  const bytes = readFileSync(file); bytes[bytes.length >> 1] ^= 1; writeFileSync(file, bytes);
  await assert.rejects(authenticateFile(file, key), /authentication/);
  assert.equal(readdirSync(dir).length, 2, "nothing else is written");
}));

test("FS-45: the pen drive gets the newest of each, a note without the key, and keeps four weeks", async () => folder(async (dir) => {
  const from = join(dir, "local"), drive = join(dir, "E"); mkdirSync(drive);
  await assert.rejects(copyToDrive(from, drive, key), /no database backup/);
  await assert.rejects(copyToDrive(from, join(dir, "missing"), key), /not there/);
  writeFileSync(join(drive, "accounts.xlsx"), "the owner's own file");
  for (let week = 0; week < 6; week += 1) {
    const date = new Date(Date.UTC(2026, 10, 23, 16, 30) + week * 7 * 86_400_000);
    await make(from, "database", date); await make(from, "files", date);
    const done = await copyToDrive(from, drive, key, date);
    assert.equal(done.copied.length, 2); assert.ok(done.ageHours < 1);
  }
  const target = join(drive, FOLDER);
  assert.equal(listBackups(target, "database").length, 4); assert.equal(listBackups(target, "files").length, 4);
  assert.equal(listBackups(target, "database")[0].stamp, listBackups(from, "database")[0].stamp);
  assert.ok(existsSync(join(drive, "accounts.xlsx")));
  assert.equal(readdirSync(target).some((name) => readdirSync(target).length && readNote(target, name).includes(key.toString("base64"))), false);
  assert.match(readFileSync(join(target, "READ-ME.txt"), "utf8"), /NOT on this drive/);
  // A backup that changed on the office computer is not copied.
  writeFileSync(join(from, listBackups(from, "database")[0].parts[0]), "changed");
  await assert.rejects(copyToDrive(from, drive, key), /damaged or incomplete/);
}));

test("FS-45: a stored file lost, damaged or added after the nightly run stops the pen drive copy", async () => folder(async (dir) => {
  const from = join(dir, "local"), drive = join(dir, "E"), date = new Date("2026-12-28T16:30:00Z"); mkdirSync(drive);
  await make(from, "database", date);
  const files = await make(from, "files", date), objects = join(from, files.parts[0], "objects"), first = join(objects, "000001.enc"), good = readFileSync(first);
  const refused = async (why) => {
    assert.equal(await matchesReceipt(files, key), false, why);
    await assert.rejects(copyToDrive(from, drive, key, date), /damaged or incomplete/, why);
    assert.equal(existsSync(join(drive, FOLDER)), false, `${why}: nothing is copied`);
  };
  rmSync(first); await refused("lost");
  const bad = Buffer.from(good); bad[bad.length - 20] ^= 1; writeFileSync(first, bad); await refused("damaged");
  writeFileSync(first, good); writeFileSync(join(objects, "000009.enc"), "stray"); await refused("added");
  rmSync(join(objects, "000009.enc"));
  assert.equal((await copyToDrive(from, drive, key, date)).copied.length, 2);
}));
const readNote = (dir, name) => name.endsWith(".txt") || name.endsWith(".json") ? readFileSync(join(dir, name), "utf8") : "";

test("FS-45: the database password goes through the environment, never the command line or the log", () => {
  const env = connectionEnv("postgresql://postgres.abc:p@ss/w%23rd@pooler.example.com:5432/postgres");
  assert.deepEqual([env.PGUSER, env.PGPASSWORD, env.PGHOST, env.PGPORT, env.PGDATABASE, env.PGSSLMODE], ["postgres.abc", "p@ss/w#rd", "pooler.example.com", "5432", "postgres", "require"]);
  assert.equal(connectionEnv("postgresql://postgres@localhost:5433/drill").PGSSLMODE, "prefer");
  assert.equal(connectionEnv("postgres://u:p@db.example.com/postgres?sslmode=verify-full").PGSSLMODE, "verify-full");
  assert.throws(() => connectionEnv("https://example.com"), /must start with/);
  for (const file of ["lib.mjs", "backup-database.mjs"]) assert.doesNotMatch(readFileSync(new URL(`../scripts/dr/${file}`, import.meta.url), "utf8"), /"--dbname", url/);
  const line = scrub("psql failed for postgresql://postgres:hunter2@db/postgres with key AAAABBBBCCCC", ["AAAABBBBCCCC"]);
  assert.doesNotMatch(line, /hunter2|AAAABBBB/);
});

test("FS-45: settings written by Windows PowerShell are read, and a missing one is named", async () => folder(async (dir) => {
  const file = join(dir, "config.json");
  writeFileSync(file, `\uFEFF${JSON.stringify({ home: dir, driveFolder: "G:\\My Drive\\ExtrusionOS Backups" })}`);
  const config = readConfig(file);
  assert.equal(config.backups, join(dir, "backups")); assert.deepEqual(config.keep, DEFAULT_KEEP);
  writeFileSync(file, "{}");
  assert.throws(() => readConfig(file), /home is missing/);
}));
