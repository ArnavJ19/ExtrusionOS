# 12 — Disaster recovery runbook

**Phase 17 (§52), 15 Dec 2026.** Branch `feat/phase17-continuity`. Migration `20261216300000` is not applied to hosted (D-46).

This runbook covers keeping the factory working through a network, application or database outage, and recovering afterwards. Every procedure ends with a record on `/settings/continuity`. A drill counts only after a second person confirms it there.

## 1. Recovery objectives (proposed, not met)

| Objective | Proposed | Status |
| --- | --- | --- |
| RPO: most data that may be lost | 15 minutes | **Not demonstrated.** Needs owner approval (D-45). The hosting cannot meet it today (§2). |
| RTO: longest time until the system is back | 2 hours | **Not demonstrated** on hosted. The local drill restored in 0.5 minutes (§8), but that used synthetic data on one machine. |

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
- **To reach a 15-minute RPO:** move to the Pro plan and enable point-in-time recovery (D-47). With point-in-time recovery, provider restores give minutes of loss. The daily off-provider copy then guards against losing the provider itself.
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

## 4. Backups (a person runs these; they are recorded on the continuity page)

**Key.** Generate the key once with `node scripts/dr/archive.mjs keygen`. It is 32 random bytes, base64.
- Keep it in two places that are not the backup location, for example the owner's password manager and a sealed paper copy in the office safe (D-47).
- Without the key the backups cannot be read. Anyone holding both the key and a backup can read the whole database.
- Pass the key as `DR_BACKUP_KEY` or `DR_BACKUP_KEY_FILE`. It is never stored in the database or printed.

**Database, daily (after the evening shift).** Run from the operator's machine with PostgreSQL 17+ client tools:

```
DR_BACKUP_KEY_FILE=<key file> SUPABASE_DB_URL=<connection string> EOS_PG_DUMP=<pg_dump path> EOS_PSQL=<psql path> \
  node scripts/dr/backup-database.mjs --out <folder>
```

The script does three things:
- Dumps the `public`, `private`, `auth`, `storage` and `supabase_migrations` schemas, encrypting while it streams (AES-256-GCM, authenticated). No plain copy touches the disk.
- Writes a manifest beside the archive: row counts, newest record, migration count, extensions and checksum. The manifest holds no business data.
- Prints a receipt.

Then copy both files off-provider (not Supabase, not Vercel; D-47 names the place) and record the receipt on `/settings/continuity/backups`.

**Private files, weekly.**

```
DR_BACKUP_KEY_FILE=<key file> NEXT_PUBLIC_SUPABASE_URL=<url> SUPABASE_SERVICE_ROLE_KEY=<key> node scripts/dr/backup-storage.mjs --out <folder>
```

- Every storage object is written as its own encrypted file, plus an encrypted manifest that holds the SHA-256 of each original.
- The service-role key is used only on the operator's machine.
- Record the receipt in the same way.

**Retention (proposed, D-47).** Keep:
- 14 daily database copies;
- 8 weekly database copies;
- 12 monthly database copies;
- 8 weekly file copies.

Delete older copies only after a newer restore drill has passed.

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

**Not yet run** (needs the owner, D-47): a hosted backup, an off-provider copy, a second-person confirmation, and a production-size RTO.
