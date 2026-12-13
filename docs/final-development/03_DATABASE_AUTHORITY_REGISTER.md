# 03 — Database authority register

Machine-readable register: [`db-authority-register.json`](db-authority-register.json), regenerated with `npm run db:authority` and checked in CI with `npm run db:authority -- --check` (database test job).

## How it is built

The full chain (`schema.sql`, `rls.sql`, then all 516 files in `supabase/migrations/` by filename) is replayed into a disposable PGlite database, and the current state is read from the real catalog (`pg_proc`, `pg_trigger`, `pg_class`, `pg_policy`, execute privileges). Definition history comes from a static scan of the migration text. The register therefore includes objects created through dynamic SQL, which a text-only scan misses: the static scan found 1,715 `private` functions against 1,893 in the catalog, and 837 triggers against 1,029.

The counts were cross-checked against the native PostgreSQL 17 replay: 593 `public` + 1,893 `private` functions, 1,029 triggers, 1,859 security-definer functions. They match.

Writer detection reads function bodies for `insert into` / `update` / `delete from`. Writes issued through `EXECUTE format(...)` are not attributed.

## Summary (13 Dec 2026)

| Measure | Value |
| --- | --- |
| Functions (`public` + `private`) | 2,486 |
| Security-definer functions | 1,859 |
| — executable by `authenticated` | 485 |
| — executable by `anon` | 8 (all reviewed below) |
| Functions created or replaced in more than one migration | 315 |
| Triggers | 1,029 (0 disabled) |
| Tables | 870; every `public` table has RLS enabled |
| Tables written by more than 5 functions | 25 |

## Append-only migration history

`supabase/migration-checksums.json` records a SHA-256 for each of the 516 migrations, with line endings normalised so Windows and Linux agree. `npm run db:checksums` (first step of the CI `checks` job) fails if any recorded migration changes or disappears, or if a new one is not recorded. `--record` only adds new files and never rewrites an existing hash. A correction to applied SQL has to be a new migration.

## Anonymous-executable security-definer functions

| Function | Assessment |
| --- | --- |
| `private.get_current_user_company_id`, `get_current_user_role`, `get_current_user_dealer_id`, `is_owner_or_admin`, `current_user_has_permission`, `require_staff_session` | RLS helpers. They resolve from `auth.uid()` and return null/false for an anonymous caller. They need execute rights for policy evaluation. |
| `public.ap_order_status(p_token)` | Designed public order-status link. Accepts only a 64-hex token, compares its SHA-256 hash, honours revocation and expiry, and returns a restricted view (`20261112100000`). |
| `public.ingest_foundry_instrument_packet(...)` | Designed device intake for the foundry edge agent, authenticated by device id + token (`20261201200800`). Rate limiting and device revocation are still to be verified in Phase 7/15. |

## Competing writers and mechanisms (evidence for Phases 3, 10 and 15)

| Area | Evidence from the register | Consequence | Phase |
| --- | --- | --- | --- |
| Audit evidence | `audit_logs`: 68 writer functions + 2 triggers. `audit_logs_enterprise`: 14 writer functions + 5 triggers. `compliance_audit_records`: 0 writers, 0 triggers (dead). | Two live audit mechanisms with different shapes. A reviewer has to read both to see who changed what. | 15 (§48): choose one canonical audit record and make the other a projection or retire it |
| Notifications | `notifications`: 83 writer functions (OLO, FS comms, task triggers, every Autopilot job) | Delivery rules (consent, dedupe, quiet hours) can only be enforced if every writer goes through one path | 3 (§12) |
| Tasks | `tasks`: 45 writer functions + 24 triggers (OLO, MRP, press, subcontract, Autopilot follow-ups, manual) | Duplicate active tasks for one condition are possible unless every path uses the same dedupe key | 3 (§11) |
| Domain events | Canonical `private.fs_emit` → `domain_events` with subscribers, deliveries, emit errors and daily counts. Separately: `olo_events`, `olo_task_events` and about 50 feature-specific `*_events` journals. | The outbox exists. Feature journals are histories, not competing buses, but they are not on the outbox. | 3 (§12) |
| Stock | Ledger: `stock_movements` written by 5 functions (`fs_post_stock`, custody legs, billet capture, spares). Balance-bearing rows: `inventory_items` updated by 8 functions and `profile_stock_batches` by 16, several outside the ledger path (`ap5_inventory_adjustment_unchecked`, `operator_workflow_command`, `project_packaging_consumption`, cutover posting). | The append-only ledger and the legacy balances can diverge | 10 (§29) |
| Trigger stacking | `production_jobs`: 49 triggers (26 `before update`, 21 `before insert`, 20 `after update`). `quality_inspections`, `dispatches`, `quotes`, `orders`: 13–17 per event. | PostgreSQL fires same-event triggers in name order. Behaviour depends on naming, and each change risks reordering a control. | 2 (§7): document order and ownership per table before changing any of them |
| Repeated redefinition | `private.ap_job_execute` defined 20 times, `ap_job_registry` 16, `olo_order_core` / `olo_run_all` / `ap_proposal_*` 7 each | Each Autopilot/OLO batch patched the dispatcher in place, which is fragile | 3/12: move to a registry table so a new job does not redefine the dispatcher |
