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

## Consolidation backlog, ordered by risk

1. **Stock authority (§29):** route every balance change on `inventory_items` and `profile_stock_batches` through the ledger posting functions, then make the balances projections. Begin with `ap5_inventory_adjustment_unchecked`, `operator_workflow_command` and `project_packaging_consumption`.
2. **One audit record (§48):** `audit_logs` versus `audit_logs_enterprise`. Pick the canonical one, keep the other as a view for compatibility, and remove dead `compliance_audit_records` only after confirming it is unused in the hosted database.
3. **Notification and task paths (§11–12):** one enqueue function each, with a dedupe key per operational condition.
4. **Trigger order on `production_jobs` and the other high-stack tables:** write the order and owner of each trigger before any change.
5. **Autopilot dispatcher:** registry-driven job execution, instead of redefining `ap_job_execute` for each batch.
