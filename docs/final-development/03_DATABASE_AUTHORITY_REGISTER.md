# 03 — Database authority register

Machine-readable register: [`db-authority-register.json`](db-authority-register.json), regenerated with `npm run db:authority` and checked in CI with `npm run db:authority -- --check` (database test job).

## How it is built

The full chain (`schema.sql`, `rls.sql`, then all 519 files in `supabase/migrations/` by filename) is replayed into a disposable PGlite database, and the current state is read from the real catalog (`pg_proc`, `pg_trigger`, `pg_class`, `pg_policy`, execute privileges). Definition history comes from a static scan of the migration text. The register therefore includes objects created through dynamic SQL, which a text-only scan misses: the static scan found 1,715 `private` functions against 1,893 in the catalog, and 837 triggers against 1,029.

The counts were cross-checked against the native PostgreSQL 17 replay: 593 `public` + 1,893 `private` functions, 1,029 triggers, 1,859 security-definer functions. They match.

Writer detection reads function bodies for `insert into` / `update` / `delete from`. Writes issued through `EXECUTE format(...)` are not attributed.

## Summary (13 Dec 2026)

| Measure | Value |
| --- | --- |
| Functions (`public` + `private`) | 2,487 |
| Security-definer functions | 1,860 |
| — executable by `authenticated` | 485 |
| — executable by `anon` | 8 (all reviewed below) |
| Functions created or replaced in more than one migration | 316 |
| Triggers | 1,030 (0 disabled) |
| Tables | 870; every `public` table has RLS enabled |
| Tables written by more than 5 functions | 25 |

## Append-only migration history

`supabase/migration-checksums.json` records a SHA-256 for each of the 519 migrations, with line endings normalised so Windows and Linux agree. `npm run db:checksums` (first step of the CI `checks` job) fails if any recorded migration changes or disappears, or if a new one is not recorded. `--record` only adds new files and never rewrites an existing hash. A correction to applied SQL has to be a new migration.

## Anonymous-executable security-definer functions

| Function | Assessment |
| --- | --- |
| `private.get_current_user_company_id`, `get_current_user_role`, `get_current_user_dealer_id`, `is_owner_or_admin`, `current_user_has_permission`, `require_staff_session` | RLS helpers. They resolve from `auth.uid()` and return null/false for an anonymous caller. They need execute rights for policy evaluation. |
| `public.ap_order_status(p_token)` | Designed public order-status link. Accepts only a 64-hex token, compares its SHA-256 hash, honours revocation and expiry, and returns a restricted view (`20261112100000`). |
| `public.ingest_foundry_instrument_packet(...)` | Designed device intake for the foundry edge agent, authenticated by device id + token (`20261201200800`). Rate limiting and device revocation are still to be verified in Phase 7/15. |

## Competing writers: verified outcome (Phase 2)

The register lists every function that writes a table, so a high count is where to look, not proof of a defect. Each signal was checked:

| Area | Register signal | Verified finding | Outcome |
| --- | --- | --- | --- |
| Stock | `inventory_items` 8 writers, `profile_stock_batches` 16 | Finished stock, packaging, billets and spares are posted to `stock_movements` by row triggers (`zz_fs_stock_material`, `zz_fs_finished_stock_capture`, `zz_fs_physical_stock_capture`). The 4 functions that change `inventory_items.current_stock` all insert `inventory_movements`; the others change location or reorder level only. | `20261213200000` makes the rule structural: at commit, every inventory balance must equal its ledger |
| Audit | `audit_logs` 68 writers, `audit_logs_enterprise` 14, `compliance_audit_records` 0 | Two different records (events and row-change journals), not duplicates. The reviewer page read only one of them. `compliance_audit_records` is staff-entered (external compliance audits), so it has no function writers. | `20261213300000` `audit_trail` view; Audit Logs page and CSV export use it |
| Notifications | 83 writers | One `before insert` trigger applies per-type settings to every notification. Every scheduled job was run in two consecutive daily windows on the native test database: 216 runs per window, all succeeded; window 1 created 24 notifications, window 2 created **0**. | No change needed. Limitation: the seeded data made no scheduled job create a task, so task re-raising was not exercised by this probe. |
| Tasks | 45 writers + 24 triggers | Keyed by `handoff_key`, `trigger_key`, `workflow_key` (unique per company) plus targeted open-task indexes | No change in this pass |
| Trigger stacking | `production_jobs` 49 | Order was undocumented | [`trigger-order.md`](trigger-order.md), generated and CI-checked |
| Dispatcher | `ap_job_execute` defined 20 times | 20-function wrapper chain; all 36 registered jobs reachable, no orphan | Schema contract guards it |

## Platform-independent replay

Each function in the register now carries a fingerprint of its body. A CRLF (Windows) replay and an LF replay of the same chain were compared across all functions, triggers and policies. The only difference was `public.link_billets_to_production_job`, whose text patch in `20261125140000` did not apply under CRLF. `.gitattributes` now forces LF for SQL, and `db:checksums` refuses a CRLF migration.
