# 12 — Disaster recovery runbook

**Phase 17 (§52), 15 Dec 2026.** Branch `feat/phase17-continuity`. Migration `20261216300000` is not applied to hosted (D-46).

This runbook covers keeping the factory working through a network, application or database outage, and recovering afterwards. Every procedure ends with a record on `/settings/continuity`. A drill counts only after a second person confirms it there.

## 1. Recovery objectives (approved by the owner, 28 Dec 2026)

| Objective | Approved | Status |
| --- | --- | --- |
| RPO: most data that may be lost | 1 day | **Not demonstrated** on hosted. The nightly backup (§4) is designed for it. |
| RTO: longest time until the system is back | The same working day (8 hours) | **Not demonstrated** on hosted. |

`/settings/continuity` reports the objectives as met only when three things are true:
- a database restore drill passed;
- a second person confirmed it;
- it measured both objectives within target in the last 180 days.

Until then the page says **Not demonstrated**.

## 2. What the hosting provides today (checked 15 Dec 2026)

- **Supabase project `AlExMS`:** PostgreSQL 17.6, region ap-northeast-1. The organisation is on the **Free plan**, which means:
  - there is no provider backup to restore;
  - there is no point-in-time recovery;
  - the project pauses when it is idle.
- **Consequence:** the encrypted off-provider copy (§4) is the **only** backup. With one copy a day, up to 24 hours of data can be lost.
- **To lose less than a day of data:** move to the Pro plan and enable point-in-time recovery (D-47). With point-in-time recovery, provider restores give minutes of loss. The daily off-provider copy then guards against losing the provider itself.
- **Vercel:** every deployment is kept and can be promoted again (§6).

## 3. What keeps the floor working during an outage (in the system)

| §52 item | How it works | Evidence |
| --- | --- | --- |
| Offline operator capture | Press, loading, QC sample, bundle, checklist and incident screens keep accepting entries without a connection. | `components/modules/offline/offline-core.tsx` |
| Durable local queues | Entries are kept in IndexedDB per employee and survive a reload. The panel says when a browser cannot keep them. | `lib/offline/queue.ts` |
| Retry-safe synchronization | Each entry carries its request ID from creation. The server records that ID with the effect in the same transaction (`offline_receipts`), so a resend never posts twice. | `20261114100000_autopilot_batch_6.sql` |
| Conflict detection | An entry the server refuses becomes a conflict. The employee resolves it, and the open count appears on system health and continuity. | `offline-core.tsx`, `p16_health`, `p17_signals` |
| Session expiry | Entries stay queued. The panel tells the employee to sign in again, then sends them. *(new in Phase 17)* | `needsSignIn`, `of.signIn` |
| Shared devices | Floor stations sign operators in by PIN or badge for 15 minutes, renewed by use. Queued entries belong to one employee and are never sent or shown under another sign-in; others see only a count. *(count is new in Phase 17)* Sign-ins kept alive for over 12 hours are flagged. | `20261128100000_fs_shop_floor_safety.sql`, `countOtherOwners` |
| Recovery reconciliation | After an outage, work through these lists in order: offline conflicts, unrecorded events, hand-off discrepancies, inventory integrity scan. | `/settings/system-health`, `/inventory/authority/integrity` |

## 4. Backups (nightly on the office computer, weekly on the owner's pen drive)

| When | What happens | Who |
| --- | --- | --- |
| Every night, 22:00 | The database and the private files are encrypted, read back, copied to the company's Google Drive folder, compared, and recorded in ExtrusionOS. If the computer was off, this runs when it is next on. | The office computer |
| Every morning, 08:00 | ExtrusionOS warns owner and admin if last night's backup is missing. | ExtrusionOS |
| Every week | ExtrusionOS asks the owner to copy the backup to the pen drive, on the home page and in notifications, until it is done. | Owner |

### Setting it up (once)

Before you start:
1. Migration `20261228100000_office_backup.sql` is applied to hosted.
2. The computer has Node.js 20 or later, PostgreSQL 17 or later (the command line tools), and Google Drive for desktop signed in to the **company** account.
3. You are signed in as the Windows user that stays signed in there. Locking the screen is fine; signing out stops the backup.

Then, in the project folder:

```
powershell -ExecutionPolicy Bypass -File scripts\dr\office\setup.ps1
```

Setup asks for the database address (Supabase > Connect > Session pooler, port 5432), the project URL and the service role key. It creates the backup key, schedules the nightly task, puts "Copy backup to pen drive" on the desktop, and runs the first backup.

- **The backup key** is shown once. Save it in two places that are not Google Drive or the pen drive, for example a password manager and a sealed paper in the office safe. Without it no backup can be opened. Anyone holding both the key and a backup can read the whole database.
- **Where things are:** `%USERPROFILE%\ExtrusionOS-Backup`. `backups` holds the local copies, `logs` one log a month, `last-run.json` the last result. The database address and keys are in `secrets.json`, protected by Windows for that user only.
- **To change a setting or update the scripts,** run setup again. It keeps the key and the backups.
- **Once a month,** open drive.google.com and check that last night's file arrived. The office computer can check the synced folder, not Google's side of it.

### The weekly pen drive copy

Plug the pen drive in, open "Copy backup to pen drive", wait for "Done", eject it, and keep it away from the office computer and the key. The copy is read back and recorded by itself. `/settings/continuity/weekly` shows the steps and when it was last done.

### What is kept

| Copies | Database | Private files |
| --- | --- | --- |
| Last days | 14 | 7 |
| Last weeks | 8 | 4 |
| Last months | 12 | 3 |
| On the pen drive | 4 weeks | 4 weeks |

Old copies are removed only after a new one was made, checked, copied and recorded. The newest is never removed, and no file with another name is touched. The numbers can be changed with `keep` in `config.json`.

### Running a backup by hand

`backup-database.mjs` and `backup-storage.mjs` still work on their own (each file's heading shows how). The database address is read from the environment and is not put on the command line. Record the printed receipt on `/settings/continuity/backups`.

## 5. Restore drills

**Database (quarterly, and after every major migration).** Restore into an empty database on a machine you control. The script refuses any non-local target.

```
createdb restore_drill   # fresh, empty
DR_BACKUP_KEY_FILE=<key file> EOS_RESTORE_DATABASE_URL=postgresql://postgres@localhost:5432/restore_drill \
  EOS_PSQL=... EOS_PG_RESTORE=... node scripts/dr/restore-drill.mjs --archive <file.dump.enc> --failure-at <ISO time of the simulated failure>
```

The drill checks nine things:
1. The checksum matches the receipt.
2. The archive decrypts and authenticates.
3. Sign-in identities are restored.
4. The restore completed with no errors.
5. Every public table is present.
6. The migration ledger is complete.
7. Row counts of 13 business tables match the manifest.
8. Row-level security is on for every public table.
9. An owner sign-in reads its company's orders through the policies.

It prints the drill with the measured RPO and RTO:
- **RPO** = failure moment minus the newest record restored.
- **RTO** = recovery start to checks finished.

Record the drill on `/settings/continuity/drills` with the backup it restored. A second person confirms or disputes it.

**Restoring hosted for real.** If the production database is lost:
1. Create a new Supabase project in the same region.
2. Restore the latest archive with `pg_restore --no-owner` into it. Use the drill as the rehearsal, but restore all five schemas.
3. Check the migration ledger with `scripts/check-migration-ledger.mjs`.
4. Point Vercel's environment variables at the new project and redeploy.
5. Re-upload the private files from the latest files backup.
6. Run the recovery reconciliation (§3).
7. Enter the paper registers (§7) for the gap between the backup and the failure.

**Private files (half-yearly).** Run `node scripts/dr/backup-storage.mjs --verify <backup folder>`. It decrypts every object and compares each one with the manifest.

## 6. Deployment rollback and compatibility

See `11_MIGRATION_AND_DEPLOYMENT_PLAN.md`.
- **Application:** promote the previous Vercel deployment. This takes minutes.
- **Database:** only moves forward. A bad migration is corrected by a new migration, never by restoring over live data, unless the data itself is lost.
- **Compatibility:** `/settings/continuity` lists any database function the deployed build calls that the database lacks. A rollback behind a migration, or a deploy ahead of one, shows there before staff hit it.

## 7. Manual factory recovery (system down)

Keep printed registers at each station:
- press log: job, die, billet heat, pushes, start/stop, scrap kg;
- QC samples;
- bundle and weighbridge tickets;
- dispatch gate-out: vehicle, LR number, invoice/challan, bundles;
- gate visits.

Each entry gets the time and the person's initials.

Rules while the system is down:
- **Dispatch** continues only with a printed invoice or delivery challan. Write e-way bill numbers on the gate register.
- **Payments and approvals wait.** No money release, discount or quality concession is decided on paper.

When the system is back, enter the registers in the order the material moved:
1. Receipts and billets.
2. Press and production.
3. Quality.
4. Bundles.
5. Dispatch.

Use each entry's own time. Then run the recovery reconciliation (§3). Keep the paper with the dispatch file.

Drill this once a year (manual factory drill) and once with the network unplugged on the floor (floor outage drill). Record both.

## 8. Evidence (local, synthetic data, 15 Dec 2026)

**Setup.** A disposable PostgreSQL 18.3 cluster on the development machine:
- the full chain of 542 baseline and migration files was replayed, including `20261216300000`;
- synthetic rows were added: 1 company, 2 sign-ins, 40 customers, 500 orders, and a 542-row migration ledger.

**Results.**
- `backup-database.mjs` wrote a 15.8 MB encrypted archive and its manifest.
- `restore-drill.mjs` into an empty database passed **9/9 checks**:
  - 827 of 827 public tables;
  - 542 of 542 migrations;
  - row counts identical;
  - the owner read 500 of 500 orders through row-level security.
- Measured: **RTO 0.5 minutes**; RPO 2.6 minutes (the time since the last synthetic write).

**Refusal paths, all confirmed:**
- a wrong key, and a changed byte, both fail authentication with nothing written;
- a non-empty target is refused;
- a non-local target is refused;
- no plain dump is left in the temporary folder.

**Files.** `backup-storage.mjs --verify` passed on a synthetic two-file backup, and detected a changed file.

**Office backup, 28 Dec 2026** (local, synthetic data, PostgreSQL 18.3, Windows PowerShell 5.1, a stand-in file store):
- the nightly run through `run-nightly.ps1` with Windows-protected secrets made, copied and recorded both backups;
- the pen drive copy was made and recorded;
- a restore from the pen drive copy passed 9 of 9 checks, and the files check passed 3 of 3;
- with Google Drive missing, the local copy was kept, the run reported the problem, and nothing was recorded.

**Not yet run:** `setup.ps1` on the office computer, a backup and restore of the hosted database, a real Google Drive or USB drive, a second-person confirmation, and a production-size RTO.
