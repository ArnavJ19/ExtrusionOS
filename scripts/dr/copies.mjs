// FS-45: finding, copying, checking and thinning out backup copies. Used by the nightly run and the pen drive copy.
//
// A database backup is two files, extrusionos-db-<time>.dump.enc and .manifest.json; a files backup is a folder,
// extrusionos-files-<time>. Nothing here touches a name that does not match one of those exactly.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { authenticateFile, sha256File } from "./archive.mjs";

const DATABASE = /^extrusionos-db-(\d{8}T\d{6}Z)\.dump\.enc$/, FILES = /^extrusionos-files-(\d{8}T\d{6}Z)$/;

export function timeOf(stampText) {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(stampText);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
}

/** Complete backups in a folder, newest first. A database archive without its manifest is not complete. */
export function listBackups(folder, kind) {
  if (!existsSync(folder)) return [];
  const names = readdirSync(folder), found = [];
  for (const name of names) {
    const m = (kind === "database" ? DATABASE : FILES).exec(name);
    if (!m) continue;
    const parts = kind === "database" ? [name, name.replace(/\.dump\.enc$/, ".manifest.json")] : [name];
    if (kind === "database" ? !names.includes(parts[1]) : !existsSync(join(folder, name, "RECEIPT.json"))) continue;
    found.push({ kind, folder, stamp: m[1], at: timeOf(m[1]), parts });
  }
  return found.sort((a, b) => b.at - a.at);
}

const IST = 330 * 60_000;
const day = (at) => new Date(at.getTime() + IST).toISOString().slice(0, 10);
const week = (at) => { const d = new Date(at.getTime() + IST); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };

/**
 * Which backups are no longer needed: the newest of each of the last `daily` days, `weekly` weeks and `monthly`
 * months is kept (India time, counting only days that have a backup). The newest backup is always kept.
 */
export function noLongerNeeded(backups, keep) {
  const sorted = [...backups].sort((a, b) => b.at - a.at), wanted = new Set(sorted.slice(0, 1));
  for (const [limit, period] of [[keep.daily, day], [keep.weekly, week], [keep.monthly, (at) => day(at).slice(0, 7)]]) {
    const seen = new Set();
    for (const backup of sorted) {
      const p = period(backup.at);
      if (seen.has(p)) continue;
      if (seen.size >= limit) break;
      seen.add(p); wanted.add(backup);
    }
  }
  return sorted.filter((backup) => !wanted.has(backup));
}

export function removeBackup(backup) {
  for (const part of backup.parts) rmSync(join(backup.folder, part), { recursive: true, force: true });
}

export function sizeOf(path) {
  const info = statSync(path);
  return info.isDirectory() ? readdirSync(path).reduce((sum, name) => sum + sizeOf(join(path, name)), 0) : info.size;
}
export const backupSize = (backup) => backup.parts.reduce((sum, part) => sum + sizeOf(join(backup.folder, part)), 0);

async function copyChecked(from, to) {
  if (statSync(from).isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) await copyChecked(join(from, name), join(to, name));
    return;
  }
  copyFileSync(from, to);
  // Read back from the destination: a full disk or a pulled-out drive shows here, not on the day of a restore.
  if (await sha256File(from) !== await sha256File(to)) throw new Error(`The copy of ${from} does not match the original.`);
}

/** Copies a backup to another folder, reads every copied file back and compares it, and only then gives it its real name. */
export async function copyBackup(backup, target) {
  mkdirSync(target, { recursive: true });
  // The manifest (or the folder) goes last, so an interrupted copy never looks complete.
  for (const part of backup.parts) {
    const final = join(target, part), partial = `${final}.partial`;
    if (existsSync(final)) { if (await same(join(backup.folder, part), final)) continue; rmSync(final, { recursive: true, force: true }); }
    rmSync(partial, { recursive: true, force: true });
    try { await copyChecked(join(backup.folder, part), partial); renameSync(partial, final); }
    catch (error) { try { rmSync(partial, { recursive: true, force: true }); } catch { /* the drive may be gone */ } throw error; }
  }
  return { ...backup, folder: target };
}

async function same(a, b) {
  const x = statSync(a), y = statSync(b);
  if (x.isDirectory() !== y.isDirectory()) return false;
  if (!x.isDirectory()) return x.size === y.size && await sha256File(a) === await sha256File(b);
  const names = readdirSync(a).sort();
  if (names.join("|") !== readdirSync(b).sort().join("|")) return false;
  for (const name of names) if (!await same(join(a, name), join(b, name))) return false;
  return true;
}

/** The receipt to record for a backup, read from what the backup script wrote beside it. */
export function receiptOf(backup) {
  if (backup.kind === "database") {
    const m = JSON.parse(readFileSync(join(backup.folder, backup.parts[1]), "utf8"));
    return { kind: "database", taken_at: m.taken_at, sha256: m.sha256, size_bytes: m.size_bytes, tool: "backup-database.mjs" };
  }
  const m = JSON.parse(readFileSync(join(backup.folder, backup.parts[0], "RECEIPT.json"), "utf8"));
  return { kind: "files", taken_at: m.taken_at, sha256: m.sha256, object_count: m.objects, size_bytes: backupSize(backup), tool: "backup-storage.mjs" };
}

/**
 * The backup on disk is still, completely, the one its receipt describes. For private files that means every object in
 * the encrypted manifest is present and unchanged, and nothing else is there; the manifest is read in memory only.
 */
export async function matchesReceipt(backup, key) {
  if (backup.kind === "database") return await sha256File(join(backup.folder, backup.parts[0])) === receiptOf(backup).sha256;
  const home = join(backup.folder, backup.parts[0]), manifest = join(home, "manifest.json.enc"), objects = join(home, "objects");
  if (!existsSync(manifest) || !existsSync(objects) || await sha256File(manifest) !== receiptOf(backup).sha256) return false;
  const pieces = [];
  await authenticateFile(manifest, key, (piece) => pieces.push(piece));
  const listed = JSON.parse(Buffer.concat(pieces).toString("utf8")).objects;
  if (listed.map((o) => o.file).sort().join("|") !== readdirSync(objects).sort().join("|")) return false;
  for (const object of listed) if (await sha256File(join(objects, object.file)) !== object.encrypted_sha256) return false;
  return true;
}
