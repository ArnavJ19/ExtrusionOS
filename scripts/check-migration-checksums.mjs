// Append-only guard for the migration chain.
//
// supabase/migration-checksums.json holds a SHA-256 of every migration (line endings
// normalised to LF, so Windows and Linux checkouts agree). A migration that has been
// applied to a database must never change: a correction is a new migration.
//
// It also refuses CRLF files. Several migrations patch function bodies by exact
// multi-line text; on a CRLF checkout those patches silently match nothing, so the
// same migration would build a different database on Windows. .gitattributes keeps
// SQL at LF; an older Windows checkout must re-checkout supabase/ before applying.
//
//   node scripts/check-migration-checksums.mjs           fail on any changed, removed or unrecorded file
//   node scripts/check-migration-checksums.mjs --record  record new files only; never rewrites an existing hash
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const migrations = new URL("../supabase/migrations/", import.meta.url);
const manifestFile = new URL("../supabase/migration-checksums.json", import.meta.url);

export const checksum = text => createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");

export const hasCarriageReturn = text => text.includes("\r");

export function compareChecksums(recorded, current) {
  const changed = [], removed = [], unrecorded = [];
  for (const [file, hash] of Object.entries(recorded)) {
    if (!(file in current)) removed.push(file);
    else if (current[file] !== hash) changed.push(file);
  }
  for (const file of Object.keys(current)) if (!(file in recorded)) unrecorded.push(file);
  return { changed, removed, unrecorded };
}

function currentChecksums() {
  return Object.fromEntries(readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()
    .map(file => [file, checksum(readFileSync(new URL(file, migrations), "utf8"))]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const crlf = readdirSync(migrations).filter(f => f.endsWith(".sql") && hasCarriageReturn(readFileSync(new URL(f, migrations), "utf8")));
  if (crlf.length) {
    console.error(`${crlf.length} migration(s) have CRLF line endings; text patches inside them would not apply.`);
    console.error("Re-checkout with LF: delete supabase/migrations/*.sql and run git checkout -- supabase/migrations");
    for (const file of crlf.slice(0, 20)) console.error(`  crlf: ${file}`);
    process.exit(1);
  }
  const current = currentChecksums();
  const recorded = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")).migrations : {};
  const { changed, removed, unrecorded } = compareChecksums(recorded, current);
  if (changed.length || removed.length) {
    console.error("Applied migrations must not change. Write a new migration instead.");
    for (const file of changed) console.error(`  changed: ${file}`);
    for (const file of removed) console.error(`  removed: ${file}`);
    process.exit(1);
  }
  if (process.argv.includes("--record")) {
    const next = { ...recorded };
    for (const file of unrecorded) next[file] = current[file];
    const sorted = Object.fromEntries(Object.keys(next).sort().map(file => [file, next[file]]));
    writeFileSync(manifestFile, `${JSON.stringify({ algorithm: "sha256, LF-normalised", migrations: sorted }, null, 1)}\n`);
    console.log(`Recorded ${unrecorded.length} new migration(s); ${Object.keys(sorted).length} in total.`);
  } else if (unrecorded.length) {
    console.error("New migrations are not recorded. Run: node scripts/check-migration-checksums.mjs --record");
    for (const file of unrecorded) console.error(`  unrecorded: ${file}`);
    process.exit(1);
  } else {
    console.log(`${Object.keys(current).length} migrations match their recorded checksums.`);
  }
}
