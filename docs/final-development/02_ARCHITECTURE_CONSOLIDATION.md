# 02 — Architecture consolidation

ExtrusionOS stays a modular monolith: Next.js App Router plus one Supabase PostgreSQL database. No services, backends or databases are added. Consolidation means each business responsibility has **one** owner: one command, one table of record and one place its rules live.

## Domain map

The canonical domain for code that was named after a delivery batch. Routes already use business names (`app/(dashboard)/<domain>`). The batch names survive only in `lib/autopilot-batch*`, `lib/fs-batch4` and `components/modules/autopilot-batch*` / `fs-batch4`.

| Business domain | Batch-named code that belongs to it |
| --- | --- |
| Sales, CRM, commercial | `autopilot-batch9/enquiries` (AP-008), `rate-cards` (AP-073); `autopilot-batch8/capacity` (AP-069), `customer-health` (AP-050); `autopilot-batch6/reprice` |
| Order management | `autopilot-batch7/delay` (AP-064) |
| Engineering | `autopilot-batch9/drawing-geometry` (AP-048); `autopilot-batch10/equivalents` (AP-049) |
| Production planning | `autopilot-batch6/press-plan`, `billet-length`; `autopilot-batch10/cut-combine` (AP-067), `stock-runs` (AP-068) |
| Extrusion / MES | `autopilot-batch9/job-registers`, `registers` (AP-009); `autopilot-batch10/crew` (AP-022), `energy` (AP-021) |
| Dies and tooling | `autopilot-batch8/die-attention` (AP-043), `die-availability` (AP-065) |
| Surface finishing | `autopilot-batch10/coating` (AP-055) |
| Quality | `autopilot-batch6/ncr`; `autopilot-batch8/spc` (AP-052), `certificates` (AP-020) |
| Inventory and packing | `autopilot-batch6/reorder`, `weight`; `autopilot-batch9/bundle-weights`, `scale-capture` (AP-010), `scrap-sales` (AP-074) |
| Dispatch and logistics | `autopilot-batch9/weight-notes` (AP-075) |
| Finance | `autopilot-batch6/einvoice`, `tds`; `autopilot-batch7/statements` (AP-079), `prices` (AP-057); `autopilot-batch9/cash-forecast` (AP-076) |
| Approval authority | `fs-batch4/authority` (FS-75), `weight-basis` (FS-65) |
| Reporting and KPIs | `autopilot-batch8/insights-nav` (AP-044), `saved-views` (AP-092), `print-selected` (AP-091); `fs-batch4/kpi-values` (FS-77) |
| Identity and audit | `fs-batch4/login-history` (FS-51), `record-history` (FS-79) |
| Platform health | `fs-batch4/system-health` (FS-07); `autopilot-batch6/health` |
| Autopilot governance | `autopilot-batch7/quality` (AP-003) |
| Shop-floor UX | `autopilot-batch9/floor-language` (AP-095), `pickers` |
| Systems configurator | `autopilot-batch10/systems-order` (AP-070, off pending owner decision) |

The server commands in `lib/autopilot-batch{5..10}/commands.ts` and `lib/fs-batch4/commands.ts` follow the same map, entry by entry.

## Decision: no file moves in this pass

The physical move to domain folders is **deferred**, deliberately:

1. The main checkout has 225 uncommitted changes, including `components/modules/autopilot-batch6/ncr.tsx`, `reorder.tsx` and `autopilot-batch9/drawing-geometry.tsx`. Moving those files here would make merging that work conflict-heavy (decision D-01).
2. Source-contract tests import these paths. A move is safe only when it is done as one mechanical change with re-exports at the old paths, after D-01 is settled.
3. The directive forbids movement for cosmetic consistency alone. The map above gives the ownership the directive asks for without touching working code.

When D-01 is settled, the move is one commit per domain: `git mv`, update imports, then run lint, typecheck and unit tests.

## Database consolidation tooling added

| Tool | Purpose |
| --- | --- |
| `scripts/generate-db-authority-register.mjs` (`npm run db:authority`) | Function, trigger and table ownership from the replayed catalog, plus migration history. See `03`. |
| `scripts/check-migration-checksums.mjs` (`npm run db:checksums`) | Append-only migration history |
| `scripts/lib/sql-statements.mjs` | Comment-, string- and dollar-quote-aware SQL statement splitter and DDL classifier (unit-tested in `tests/migration-tooling.test.mjs`) |

## Consolidation results (13 Dec 2026)

Each backlog item was checked against the replayed catalog before any change. Several register signals turned out to be by design; only real gaps were changed.

| Item | What the evidence showed | Change | Proof |
| --- | --- | --- | --- |
| Stock authority (§29) | Finished stock, packaging, billets and spares are copied into `stock_movements` by row triggers, so their balances cannot drift. All four functions that change `inventory_items.current_stock` also post an `inventory_movements` row. The other "writers" change location or reorder level only. The remaining gap: a privileged path could change the balance without a movement, which was only noticed at the next posting. | `20261213200000`: deferred constraint trigger refuses, at commit, an inventory balance the ledger does not explain | `tests/fs-batch2-sql.test.mjs` fails without the migration and passes with it; schema contract |
| One audit record (§48) | `audit_logs` (activity events, 68 database writers + server actions) and `audit_logs_enterprise` (row-change journals) are different records, not duplicates. The Audit Logs page and CSV export read only the second, so chemistry approvals, exports and approvals were invisible to reviewers. `compliance_audit_records` is the register of external compliance audits, not an audit log. | `20261213300000`: `public.audit_trail` view (security invoker) over both; page and export read it | Schema contract; typecheck/lint |
| Notifications and tasks (§11–12) | Scheduled jobs run once per window through `ap_job_once` (unique company/job/window). Notifications pass one `before insert` trigger (`fs_notification_levels`) that applies per-type settings. Tasks carry `handoff_key`, `trigger_key` and `workflow_key` unique keys. Re-raising across windows was measured by running every job twice (see `03`). | None beyond what the measurement found | `03` |
| Trigger order | `production_jobs` has 49 triggers; firing order was undocumented | `docs/final-development/trigger-order.md`, generated and CI-checked with the register | `npm run db:authority -- --check` |
| Autopilot dispatcher | 20 wrapper functions deep; all 36 scheduled jobs reach a handler and none is orphaned. A rewrite of the live pg_cron path would add risk without changing behaviour. | Contract: build fails if a job loses its handler or a dispatcher leaves the chain | `sql/fs-schema-contracts.sql`, negative check run |

### Defects found while consolidating

1. **Platform-dependent migrations (critical for anyone applying migrations from Windows).** Git checked out `.sql` with CRLF on Windows. Migrations that patch a function by exact multi-line text then matched nothing and did nothing, so the same chain built a different database on Windows than on Linux CI. A full catalog comparison of a CRLF replay and an LF replay (2,486 functions, 1,029 triggers, all policies) found exactly one difference: `public.link_billets_to_production_job`, patched by `20261125140000_fs_shared_finishing_lots.sql`. Under CRLF, shared production jobs again got one whole-run finishing job, which blocks per-line finishing lots. Fixed by `.gitattributes` (`*.sql text eol=lf`) and `db:checksums` now refuses CRLF migration files. **The hosted database may have been built from a CRLF copy and should be compared read-only before relying on shared finishing lots** (owner decision D-06).
2. **Finished shared jobs could never be dispatched.** `20261202100800` compared accepted finished kg with the press output kg; finishing rejections make that impossible. `20261213400000` restores per-lot release (still capped by `zzzz_fs_bind_packed_finishing`) and keeps the whole-job rule for mill finish.

### Deferred, with reasons

- Moving batch-named folders into domain folders: blocked by D-01 (uncommitted work in the main checkout).
- Replacing the dispatcher chain with a handler table: no behaviour gain; the contract above now protects the chain.
