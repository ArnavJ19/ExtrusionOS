// FS-45: the owner's weekly copy on a pen drive or external disk. Started by office/pen-drive.ps1.
//
//   node pen-drive.mjs --config <config.json> --to E:\
//
// Copies the newest database backup and the newest private-files backup from this computer, reads every copied file
// back, keeps the last four of each on the drive, and records the copy in ExtrusionOS. The backups stay encrypted and
// the key is never copied, so a lost pen drive cannot be read.
import { existsSync, mkdirSync, statfsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readKey } from "./archive.mjs";
import { backupSize, copyBackup, listBackups, matchesReceipt, noLongerNeeded, receiptOf, removeBackup } from "./copies.mjs";
import { args } from "./lib.mjs";
import { readConfig, record, scrub } from "./nightly.mjs";

export const FOLDER = "ExtrusionOS-backup", KEEP = { daily: 0, weekly: 4, monthly: 0 };
const NOTE = `ExtrusionOS backup copies

These files are encrypted. They can only be opened with the backup key, which is NOT on this drive.
Keep the key and this drive in different places.

To restore: follow section 5 of docs/final-development/12_DISASTER_RECOVERY_RUNBOOK.md in the ExtrusionOS project,
or hand this drive and the key to the person who looks after ExtrusionOS.
`;

/** Checks the newest backups in `from` completely, copies them to the drive at `to`, and returns what was copied. */
export async function copyToDrive(from, to, key, now = new Date()) {
  if (!existsSync(to)) throw new Error(`${to} is not there. Plug the pen drive in and try again.`);
  const target = join(to, FOLDER);
  if (resolve(target).toLowerCase().startsWith(resolve(from).toLowerCase())) throw new Error("Choose the pen drive, not the backup folder.");
  const newest = ["database", "files"].map((kind) => listBackups(from, kind)[0]).filter(Boolean);
  if (newest[0]?.kind !== "database") throw new Error("There is no database backup on this computer yet. Run the nightly backup first.");
  for (const backup of newest) if (!await matchesReceipt(backup, key)) throw new Error(`The backup ${backup.parts[0]} on this computer is damaged or incomplete. Run the nightly backup again.`);
  const needed = newest.reduce((sum, backup) => sum + backupSize(backup), 0), disk = statfsSync(to);
  if (disk.bavail * disk.bsize < needed * 1.05) throw new Error(`The pen drive needs ${Math.ceil(needed / 1e6)} MB free.`);
  mkdirSync(target, { recursive: true });
  for (const backup of newest) await copyBackup(backup, target);
  writeFileSync(join(target, "READ-ME.txt"), NOTE);
  for (const kind of ["database", "files"]) noLongerNeeded(listBackups(target, kind), KEEP).forEach(removeBackup);
  return { target, copied: newest, ageHours: (now - newest[0].at) / 3600_000 };
}

async function main() {
  const opt = args();
  if (typeof opt.config !== "string" || typeof opt.to !== "string") throw new Error("Give --config <config.json> and --to <drive>.");
  const config = readConfig(opt.config);
  const done = await copyToDrive(config.backups, opt.to, readKey());
  console.log(`Copied and checked: ${done.copied.map((b) => b.parts[0]).join(", ")}`);
  if (done.ageHours > 48) console.log(`Note: the newest backup is ${Math.floor(done.ageHours / 24)} days old. Check the nightly backup.`);
  try {
    for (const backup of done.copied) record(receiptOf(backup), "removable", config.penDriveLabel ?? "Owner's pen drive");
    console.log("Recorded in ExtrusionOS. You can remove the pen drive after ejecting it.");
  } catch (error) {
    throw new Error(`The copy is good, but it could not be recorded in ExtrusionOS (${scrub(error.message)}). Connect to the internet and run this again.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main().catch((error) => { console.error(scrub(error.message)); process.exitCode = 1; });
