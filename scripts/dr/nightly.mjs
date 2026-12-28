// FS-45: the office computer's nightly backup. Started by the Windows scheduled task through office/run-nightly.ps1.
//
//   node nightly.mjs --config <config.json>
//
// 1. Encrypted database backup, then the private files (backup-database.mjs, backup-storage.mjs).
// 2. Every new archive is read back and its authentication checked with the key.
// 3. Copied to the Google Drive folder; every copied file is read back and compared.
// 4. The receipt is recorded in ExtrusionOS (private.record_office_backup).
// 5. Old copies are thinned out, only after everything above worked for that kind.
//
// One failing part does not stop the others. The exit code is 1 when anything failed, and ExtrusionOS warns the
// owner by itself when no new backup is recorded, so a computer that never starts is noticed too.
// Passwords and the key come from the environment and are never written to the log.
import { spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { authenticateFile, readKey } from "./archive.mjs";
import { copyBackup, listBackups, matchesReceipt, noLongerNeeded, receiptOf, removeBackup } from "./copies.mjs";
import { args, psql } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_KEEP = { database: { daily: 14, weekly: 8, monthly: 12 }, files: { daily: 7, weekly: 4, monthly: 3 } };

export function readConfig(path) {
  const config = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  for (const name of ["home", "driveFolder"]) if (typeof config[name] !== "string" || !config[name]) throw new Error(`${name} is missing from ${path}.`);
  return { keep: DEFAULT_KEEP, driveLabel: "Google Drive (company account)", ...config, backups: join(config.home, "backups"), logs: join(config.home, "logs") };
}

/** Removes anything that looks like a secret before a line reaches the log. */
export function scrub(text, secrets = [process.env.SUPABASE_DB_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.DR_BACKUP_KEY]) {
  let out = String(text).replace(/postgres(?:ql)?:\/\/\S+/gi, "<database address>");
  for (const secret of secrets) if (secret && secret.length > 7) out = out.replaceAll(secret, "<secret>");
  return out;
}

/** Records a receipt over the database connection. */
export function record(receipt, medium, label, url = process.env.SUPABASE_DB_URL) {
  const json = JSON.stringify({ ...receipt, medium, location_label: label });
  if (json.includes("$receipt$")) throw new Error("Unexpected receipt.");
  return psql(url, `select private.record_office_backup($receipt$${json}$receipt$::jsonb);`);
}

function lock(path) {
  if (existsSync(path) && Date.now() - statSync(path).mtimeMs > 6 * 3600_000) rmSync(path, { force: true }); // left by a crash
  try { const fd = openSync(path, "wx"); return () => { closeSync(fd); rmSync(path, { force: true }); }; }
  catch { throw new Error("Another backup is already running."); }
}

async function main() {
  const opt = args(), config = readConfig(typeof opt.config === "string" ? opt.config : join(here, "..", "config.json"));
  for (const folder of [config.backups, config.logs]) mkdirSync(folder, { recursive: true });
  const started = new Date(), logFile = join(config.logs, `backup-${started.toISOString().slice(0, 7)}.log`);
  const log = (line) => { const text = scrub(line); console.log(text); appendFileSync(logFile, `${new Date().toISOString()}  ${text}\n`); };
  const release = lock(join(config.home, "backup.lock"));
  const problems = [];
  try {
    const key = readKey();
    log("Backup started.");
    for (const [kind, script] of [["database", "backup-database.mjs"], ["files", "backup-storage.mjs"]]) {
      const name = kind === "database" ? "Database" : "Private files";
      try {
        const run = spawnSync(process.execPath, [join(here, script), "--out", config.backups], { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
        if (run.status !== 0) throw new Error((run.stderr || run.error?.message || "the backup script stopped").trim().split("\n").slice(-2).join(" "));
        const made = listBackups(config.backups, kind)[0];
        if (!made || made.at < new Date(started.getTime() - 1000)) throw new Error("the backup script finished without a new backup.");
        const files = kind === "database" ? [join(made.folder, made.parts[0])]
          : [join(made.folder, made.parts[0], "manifest.json.enc"), ...readdirSync(join(made.folder, made.parts[0], "objects")).map((f) => join(made.folder, made.parts[0], "objects", f))];
        for (const file of files) await authenticateFile(file, key);
        if (!await matchesReceipt(made, key)) throw new Error("the new backup does not match its own list of files.");
        log(`${name}: backed up and readable with the key.`);

        // Its own parent must exist: if Google Drive is not running, creating the folder would only make a local copy.
        if (!existsSync(dirname(config.driveFolder))) throw new Error(`${dirname(config.driveFolder)} is not there. Open Google Drive on this computer; the local copy is safe.`);
        await copyBackup(made, config.driveFolder);
        log(`${name}: copied to Google Drive and checked.`);
        record(receiptOf(made), "cloud_folder", config.driveLabel);
        log(`${name}: recorded in ExtrusionOS.`);
        for (const folder of [config.backups, config.driveFolder]) {
          const old = noLongerNeeded(listBackups(folder, kind), config.keep[kind]);
          old.forEach(removeBackup);
          if (old.length) log(`${name}: removed ${old.length} old cop${old.length === 1 ? "y" : "ies"} from ${folder}.`);
        }
      } catch (error) { problems.push(`${name}: ${scrub(error.message)}`); log(`${name} FAILED: ${error.message}`); }
    }
  } catch (error) { problems.push(scrub(error.message)); log(`FAILED: ${error.message}`); }
  finally { release(); }
  writeFileSync(join(config.home, "last-run.json"), `${JSON.stringify({ started_at: started.toISOString(), finished_at: new Date().toISOString(), ok: problems.length === 0, problems }, null, 2)}\n`);
  log(problems.length ? "Finished with problems." : "Finished. Everything worked.");
  process.exitCode = problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main().catch((error) => { console.error(scrub(error.message)); process.exitCode = 1; });
