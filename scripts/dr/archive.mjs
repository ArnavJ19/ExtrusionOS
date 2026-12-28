// Phase 17 (§52): the encrypted archive format used by every backup script.
//
//   "EOSDR1" (6 bytes) | nonce (12 bytes) | AES-256-GCM ciphertext | authentication tag (16 bytes)
//
// The key is 32 random bytes, given as base64 in DR_BACKUP_KEY (or a file named by DR_BACKUP_KEY_FILE). It is never
// written next to the archives and never stored in the database; the runbook says who keeps it (D-47). A wrong key
// or a changed byte makes decryption fail; nothing partial is left behind.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, fstatSync, openSync, readFileSync, readSync, renameSync, rmSync } from "node:fs";
import { once } from "node:events";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

export const MAGIC = Buffer.from("EOSDR1");
const NONCE = 12, TAG = 16;

export function generateKey() { return randomBytes(32).toString("base64"); }

export function readKey(env = process.env) {
  const raw = env.DR_BACKUP_KEY_FILE ? readFileSync(env.DR_BACKUP_KEY_FILE, "utf8").trim() : env.DR_BACKUP_KEY?.trim();
  if (!raw) throw new Error("Set DR_BACKUP_KEY (base64 of 32 bytes) or DR_BACKUP_KEY_FILE. Generate one with: node scripts/dr/archive.mjs keygen");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("The backup key must be 32 bytes, base64-encoded.");
  return key;
}

/** Hashes what passes through, so the receipt's SHA-256 is of the encrypted bytes actually written. */
function hashing(hash) {
  return new Transform({ transform(chunk, _enc, done) { hash.update(chunk); done(null, chunk); } });
}

/** Encrypts a readable stream into `path` (written to a temporary name, renamed when complete). */
export async function encryptStream(source, path, key) {
  const nonce = randomBytes(NONCE), cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(MAGIC);
  const hash = createHash("sha256"), partial = `${path}.partial`;
  const out = createWriteStream(partial, { flags: "wx" });
  let size = 0;
  try {
    const write = async (chunk) => { hash.update(chunk); size += chunk.length; if (!out.write(chunk)) await once(out, "drain"); };
    await write(MAGIC); await write(nonce);
    const encrypted = source.pipe(cipher);
    source.on("error", (error) => encrypted.destroy(error));
    for await (const chunk of encrypted) await write(chunk);
    await write(cipher.getAuthTag());
    await new Promise((resolve, reject) => out.end((error) => error ? reject(error) : resolve()));
    renameSync(partial, path);
  } catch (error) { out.destroy(); rmSync(partial, { force: true }); throw error; }
  return { sha256: hash.digest("hex"), size_bytes: size };
}

export function encryptFile(source, path, key) { return encryptStream(createReadStream(source), path, key); }

/** Decrypts `path` into `target`; the target appears only if the authentication tag verifies. */
export async function decryptFile(path, target, key) {
  const fd = openSync(path, "r");
  const { size } = fstatSync(fd);
  const head = Buffer.alloc(MAGIC.length + NONCE), tag = Buffer.alloc(TAG);
  try {
    if (size < head.length + TAG) throw new Error("Not an ExtrusionOS backup archive (too short).");
    readSync(fd, head, 0, head.length, 0);
    readSync(fd, tag, 0, TAG, size - TAG);
  } finally { closeSync(fd); }
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not an ExtrusionOS backup archive.");
  const decipher = createDecipheriv("aes-256-gcm", key, head.subarray(MAGIC.length));
  decipher.setAAD(MAGIC); decipher.setAuthTag(tag);
  const partial = `${target}.partial`;
  try {
    // An empty source file encrypts to header + tag only; there is no ciphertext range to read, but the tag is still verified.
    const body = size === head.length + TAG ? Readable.from([]) : createReadStream(path, { start: head.length, end: size - TAG - 1 });
    await pipeline(body, decipher, createWriteStream(partial, { flags: "wx" }));
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { force: true });
    throw new Error(/auth|unable/i.test(String(error?.message)) ? "The archive failed authentication: wrong key or changed bytes." : error.message);
  }
}

/**
 * Reads the whole archive and checks its authentication tag without writing the plain data anywhere. `onPlain` receives
 * the decrypted pieces; use them only after this returns, when the tag has been checked.
 */
export async function authenticateFile(path, key, onPlain = () => {}) {
  const fd = openSync(path, "r"), head = Buffer.alloc(MAGIC.length + NONCE), tag = Buffer.alloc(TAG);
  let size;
  try {
    ({ size } = fstatSync(fd));
    if (size < head.length + TAG) throw new Error("Not an ExtrusionOS backup archive (too short).");
    readSync(fd, head, 0, head.length, 0); readSync(fd, tag, 0, TAG, size - TAG);
  } finally { closeSync(fd); }
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not an ExtrusionOS backup archive.");
  const decipher = createDecipheriv("aes-256-gcm", key, head.subarray(MAGIC.length));
  decipher.setAAD(MAGIC); decipher.setAuthTag(tag);
  if (size > head.length + TAG) for await (const chunk of createReadStream(path, { start: head.length, end: size - TAG - 1 })) onPlain(decipher.update(chunk));
  try { decipher.final(); } catch { throw new Error("The archive failed authentication: wrong key or changed bytes."); }
}

export async function sha256File(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hashing(hash), new Transform({ transform(_c, _e, done) { done(); } }));
  return hash.digest("hex");
}

export function stamp(date = new Date()) { return date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z"); }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "keygen") console.log(generateKey());
  else if (process.argv[2] === "verify" && process.argv[3]) console.log(await sha256File(process.argv[3]));
  else if (process.argv[2]) { console.error("Usage: node scripts/dr/archive.mjs keygen | verify <archive>"); process.exitCode = 2; }
}
