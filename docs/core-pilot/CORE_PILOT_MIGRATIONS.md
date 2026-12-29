# Core pilot migration and recovery evidence

## On this branch (28 December 2026)

The core pilot repairs were moved onto the latest `main` without the door and window work. They carry new numbers so that a fresh replay applies them after everything already on `main` and on the hosted database. A trial of all fifteen on the hosted database passed on 28 December 2026 and was rolled back. All fifteen were applied there on 29 December 2026, and the recorded text matches the files. The one difference is in `20261228112000`, whose hosted record lacks the three explanatory comment lines at the top. Do not edit these files again; correct them with a new migration.

Hosted keeps Windows line endings in many older functions, so each migration that changes a function by its text removes them first.

| Number in the reports below | File on this branch |
| --- | --- |
| `20261220110000` to `20261220120000` | `20261228110000` to `20261228120000`, same names |
| `20261223100000_fix_ambiguous_function_aliases` | `20261228130000`. The billet length part was removed: `20261226110000_press_limits_read` already corrects it |
| `20261223110000_screen_read_columns` | `20261228131000` |
| `20261223120000_core_pilot_period_posting_serialization` | `20261228132000` |
| `20261223140000_fix_profile_routing_save` | `20261228133000`. Hosted already has this repair in another form, which the file accepts |
| `20261223150000_dealer_login_boundary` | Not included. Replaced by `20261224700000_dealer_login_boundary` on `main` |

The pilot packaging script and its overlay list are also left out: they existed to separate the core files from the mixed working tree. The rest of this document is the earlier evidence, for the numbers and packages of that time.


## Release chain

The tested core-only source is the plain candidate package `core-pilot-candidate-v3`, manifest SHA-256 `82efe4a4e2b7299675a4a2b701eb8aa38af90843583dd596eb75afe1c6ef448b`. It contains 4,969 source paths and the 543-migration chain from the clean final-development tree. The package's migration checksum check passed for all 543 files. The PostgreSQL 17 replay also applied two baseline files and all 543 migrations in order.

The root checkout is a mixed working tree and is not a valid source for a full core replay. Its migration directory contains the 543 core files and 248 root-only fenestration migrations. Five timestamps have files from both streams: `20261213100000`, `20261213200000`, `20261214100000`, `20261214200000`, and `20261215000000`. Those duplicate version keys make a root-wide migration ledger ambiguous. The root checksum script also rejects 430 core files whose working-tree bytes have CRLF line endings against the LF checksum manifest, and the 248 extra migrations are not in that manifest. No migration was normalized, deleted, or added to resolve this mixed-tree condition.

Select the verified core chain from the exact candidate manifest. Do not combine every root migration by filename or timestamp. Preserve fenestration files and investigate their hosted schema dependencies separately before any upgrade of a database that may already contain them.

## Executed database checks

| Check | Result | Scope |
| --- | --- | --- |
| Candidate migration checksum | Passed, 543 of 543 | Raw SHA-256 checks against the candidate's recorded ledger. |
| PGlite replay | Passed, 545 of 545 input files | Two baseline/platform inputs plus 543 migrations; the isolated replay runner reported zero failures. |
| PostgreSQL native replay | Passed | PostgreSQL 17.12 applied two baselines and 543 migrations; `sql/fs-schema-contracts.sql` passed. |
| PostgreSQL concurrency/security batches | Passed | Native isolated batches 1–10 and Phase 19 completed; see [security evidence](./CORE_PILOT_SECURITY.md). |
| Full PGlite database layer | Interrupted, incomplete | `npm run test:database`, candidate v3, emitted passing TAP checks through #1353. Session 8805 later disappeared and has no final TAP summary or durable log, so the run is not a pass. |
| Hosted migration ledger | Not verified | No hosted connection or database mutation was used. |

The historical final-development documentation recorded 571 applied migration rows as of its 19 December 2026 inspection. That report is not a current hosted ledger export and does not establish which migrations are applied now. Reconcile the actual hosted `supabase_migrations.schema_migrations` versions, names and function/table definitions against the selected 543-file chain before a staging or production upgrade. No hosted object or ledger was changed in this work.

## Backup and restore

The repository's supported workflow is `scripts/dr/backup-database.mjs` plus `scripts/dr/restore-drill.mjs`. It streams a `pg_dump` custom archive through AES-256-GCM, records the encrypted archive checksum and selected table counts, then authenticates and restores to an empty local database. The restore drill checks the archive receipt, key authentication, public table and migration counts, selected business table row counts, RLS on public tables, and an owner-scoped order read.

The Windows host has PostgreSQL 18 client/server binaries but no PostgreSQL 17 installation. The repository's opt-in adapter in `scripts/dr/lib.mjs` ran the existing scripts through an isolated PostgreSQL 17.12 Docker container only when `EOS_PG_DOCKER_CONTAINER` named a running container labeled `codex.fs-replay=true` with no published ports. It limited database names to `fs_replay` and fresh `restore_drill_*` names. Current Docker checks fail because the Docker Desktop Linux engine pipe is absent; the service status could not be inspected without elevation.

The repository backup and restore scripts completed one local synthetic rehearsal with 9 of 9 checks passing: encrypted archive checksum, AES-GCM authentication, 61 auth users, restore without errors, 828 of 828 public tables, 543 of 543 migration rows, selected table row counts, RLS enabled on every public table, and an owner-scoped order read of 6 of 6. The encrypted archive was 15,668,554 bytes with SHA-256 `52480388cf76c013d91c3ff8ecea01c98e70339ca5b757867aed7ce9ef5034c7`. The one-time key and temporary archive were removed after the drill. A fresh restore database was used; because the Docker engine became unavailable afterward, its removal could not be independently confirmed by a later catalog query.

The script's reported 1.8-minute RTO is its elapsed time from restore-drill start through checks on synthetic data. Its 32.8-minute `rpo_minutes` value is the time between the script's default `failure_at` timestamp and the newest restored synthetic record timestamp. No defined write-loss window was created, so this is record age, not measured data loss or a production RPO. Treat RPO as unmeasured.

Database dumps include Storage metadata in the selected schemas, not Supabase Storage object bytes. File recovery and signed-link behavior need a separate object backup and restore rehearsal. The local rehearsal is synthetic and does not establish off-provider retention, key custody, recovery time under load, or a second-person confirmation. The tested DR adapter is currently SHA-256 `d9c4ffc13680da460c529011132e972121359da97781036e968d363b7fa8f674` in `scripts/dr/lib.mjs`.
