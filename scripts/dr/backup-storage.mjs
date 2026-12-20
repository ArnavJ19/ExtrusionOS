// Phase 17 (§52): separate, encrypted backup of the private files (Supabase Storage), and its restore check.
//
//   Backup:  DR_BACKUP_KEY=<base64> NEXT_PUBLIC_SUPABASE_URL=<url> SUPABASE_SERVICE_ROLE_KEY=<key> \
//              node scripts/dr/backup-storage.mjs --out <folder>
//   Verify:  DR_BACKUP_KEY=<base64> node scripts/dr/backup-storage.mjs --verify <folder>/<backup-folder>
//
// Run from an operator's machine only (it needs the service-role key, which never goes to a browser). Each object is
// downloaded into memory and written encrypted under <backup-folder>/objects/, so no plain copy touches the disk.
// manifest.json.enc lists bucket, path, size and the SHA-256 of the original bytes; the receipt's SHA-256 is that of
// the encrypted manifest. --verify decrypts every object and compares it with the manifest: the private-file restore
// drill. Copy the folder off-provider and record the receipt on /settings/continuity/backups.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { createClient } from "@supabase/supabase-js";
import { decryptFile, encryptStream, readKey, sha256File, stamp } from "./archive.mjs";
import { args } from "./lib.mjs";

const opt = args();
const key = readKey();
const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");

async function listAll(storage, bucket, prefix = "") {
  const found = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await storage.from(bucket).list(prefix, { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error(`Listing ${bucket}/${prefix} failed: ${error.message}`);
    for (const item of data ?? []) {
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.id === null) found.push(...await listAll(storage, bucket, path)); else found.push(path);
    }
    if ((data ?? []).length < 1000) return found;
  }
}

async function backup() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL, service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !service) { console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment."); process.exit(2); }
  const { storage } = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const takenAt = new Date();
  const folder = join(resolve(typeof opt.out === "string" ? opt.out : "dr-backups"), `extrusionos-files-${stamp(takenAt)}`);
  mkdirSync(join(folder, "objects"), { recursive: true });
  const { data: buckets, error } = await storage.listBuckets();
  if (error) throw new Error(`Listing buckets failed: ${error.message}`);
  const objects = [];
  let n = 0;
  for (const bucket of buckets) {
    for (const path of await listAll(storage, bucket.id)) {
      const { data: blob, error: e } = await storage.from(bucket.id).download(path);
      if (e) throw new Error(`Download of ${bucket.id}/${path} failed: ${e.message}`);
      const bytes = Buffer.from(await blob.arrayBuffer());
      const file = `${String(++n).padStart(6, "0")}.enc`;
      const written = await encryptStream(Readable.from([bytes]), join(folder, "objects", file), key);
      objects.push({ bucket: bucket.id, path, size: bytes.length, sha256: sha(bytes), file, encrypted_sha256: written.sha256 });
    }
  }
  const manifest = { format: "extrusionos-dr-1", kind: "files", taken_at: takenAt.toISOString(), finished_at: new Date().toISOString(),
    buckets: buckets.map((b) => ({ id: b.id, public: b.public })), objects };
  const receipt = await encryptStream(Readable.from([Buffer.from(JSON.stringify(manifest))]), join(folder, "manifest.json.enc"), key);
  writeFileSync(join(folder, "RECEIPT.json"), `${JSON.stringify({ kind: "files", taken_at: manifest.taken_at, sha256: receipt.sha256, objects: objects.length }, null, 2)}\n`, { flag: "wx" });
  console.log(JSON.stringify({ receipt: { kind: "files", taken_at: manifest.taken_at, encryption: "aes-256-gcm", sha256: receipt.sha256,
    size_bytes: objects.reduce((s, o) => s + o.size, 0) || undefined, object_count: objects.length, tool: "backup-storage.mjs" }, folder,
    next: "Copy the folder off-provider, then record the receipt on /settings/continuity/backups." }, null, 2));
}

async function verify(folder) {
  const started = new Date(), work = join(tmpdir(), `extrusionos-files-verify-${process.pid}`);
  mkdirSync(work, { recursive: true });
  try {
    await decryptFile(join(folder, "manifest.json.enc"), join(work, "manifest.json"), key);
    const manifest = JSON.parse(readFileSync(join(work, "manifest.json"), "utf8"));
    const listed = new Set(manifest.objects.map((o) => o.file)), present = new Set(readdirSync(join(folder, "objects")).filter((f) => f.endsWith(".enc")));
    const bad = [];
    for (const o of manifest.objects) {
      if (!present.has(o.file)) { bad.push(`${o.bucket}/${o.path}: missing`); continue; }
      const plain = join(work, "object");
      try {
        await decryptFile(join(folder, "objects", o.file), plain, key);
        if (await sha256File(plain) !== o.sha256) bad.push(`${o.bucket}/${o.path}: checksum differs`);
      } catch (error) { bad.push(`${o.bucket}/${o.path}: ${error.message}`); }
      finally { rmSync(plain, { force: true }); }
    }
    const extra = [...present].filter((f) => !listed.has(f));
    const checks = [
      { name: "File manifest decrypts and authenticates", passed: true },
      { name: `Every listed file present and identical (${manifest.objects.length - bad.length} of ${manifest.objects.length})`, passed: bad.length === 0 },
      { name: "No unlisted file in the backup folder", passed: extra.length === 0 },
    ];
    for (const b of bad.slice(0, 10)) console.error(`FAIL  ${b}`);
    const finished = new Date();
    console.log(JSON.stringify({ drill: { kind: "files_restore", failure_at: started.toISOString(), recovered_data_at: manifest.taken_at,
      started_at: started.toISOString(), finished_at: finished.toISOString(), outcome: checks.every((c) => c.passed) ? "passed" : "failed", checks },
      next: "Record this drill on /settings/continuity/drills with the files backup; a second person confirms it." }, null, 2));
    process.exitCode = checks.every((c) => c.passed) ? 0 : 1;
  } finally { rmSync(work, { recursive: true, force: true }); }
}

if (typeof opt.verify === "string") {
  if (!existsSync(join(opt.verify, "manifest.json.enc"))) { console.error("--verify takes a backup folder that contains manifest.json.enc."); process.exit(2); }
  await verify(opt.verify);
} else await backup();
