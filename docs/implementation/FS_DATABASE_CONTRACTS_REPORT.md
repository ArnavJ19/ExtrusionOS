# Database Contracts and Master Data

The workstream uses the existing ExtrusionOS application, Next.js server actions, and Supabase PostgreSQL. The owner and administrator entry points are **Settings > Master data governance** and **Settings > Reference health**.

| Item | What the integrated implementation covers | Remaining scope |
| --- | --- | --- |
| FS-41 | Supabase-generated database types and a regeneration gate. The master worklist, approval, consolidation, calendar and reference RPCs validate results with Zod. | Legacy RPC callers still need individual input and output contracts. |
| FS-46 | A native PostgreSQL replay and an independently restored squashed baseline. The comparison includes schema, grants and migration-seeded records. | Adopt a fresh-install baseline after hosted ledger reconciliation and go-live stabilisation. |
| FS-81 | Company-scoped completeness, duplicate comparison and reviewed retirement. GSTIN, section weight, allowed alloys and credit-limit changes go through recorded review. The existing drawing and technical steward approvals keep their established route. | Factory users still need to review existing duplicates and incomplete records. |
| FS-82 | The India business date, shift day and financial year are shown together. Numbering and operational date defaults use the shared service. CI rejects server-local dates in database routines and date defaults. | Remaining ad hoc application date calculations still need conversion where they represent an India business date. |
| FS-101 | A generated map of core triggers. One history trigger per core table writes the lightweight and detailed audit entries. | Validate and derive triggers with different update columns, timing or preconditions remain separate. |
| FS-102 | Fifty-three private handlers for assurance review, lifecycle review and the purchasing command body. Existing public contracts stay callable by their approved roles. | Refactoring the other large routines requires separate regression coverage. |
| FS-103 | Drops proven duplicate indexes from an allowlist, adds six missing indexes on hot foreign-key children, and lets PostgreSQL compute identity predicates once per query on the reviewed tables. | Overlapping RLS policies and unused indexes still need the permission matrix and production usage evidence. |
| FS-104 | Five generated workflow state lists, shared transitions for quotes, dispatch and production, and checks on four previously unconstrained primary status columns. | Additional legacy status and history fields and other transition paths still need review. |
| FS-105 | Versioned quote revision, technical specification and issued invoice snapshots. The writers reject malformed snapshots, and technical readers handle existing unversioned snapshots. | Other business JSON snapshots need field-specific contracts. |
| FS-116 | Same-company, history-preserving foreign keys for the 15 catalogue links plus both maintenance-expense source references. Reference health reports unresolved rows and validates clean keys during migration. | Confirm hosted maintenance links after migration. |
| FS-136 | A revision-aware quote conversion and a single receipt entry point. CI checks the callable public catalog for overloads and legacy names. | Confirm the hosted application and ledger together after migration. |

## Verification

The native PostgreSQL 17 replay applied 337 baseline and migration files. A separate restore matched the replayed schema, grants and migration seed data. The generated artifacts matched a local Supabase replay with Supabase CLI 2.121.0. See [the catalog](../DATABASE_CATALOG.generated.md), [the SQL gate](../../sql/database-contracts.sql) and [the regression tests](../../tests/fs-database-contracts-sql.test.mjs).

An independent-session check held a customer insert open in PostgreSQL while a second connection submitted the same normalised identity. The first row committed and the second insert returned the duplicate error.

Lint, TypeScript checking and the production build passed. The final focused regression run passed 96 tests. The full `npm test` run recorded 3,847 passes out of 3,849. A statement browser assertion matched two messages, and a stale-profile fixture attempted a direct weight change. The corrected statement cases passed at both viewport sizes, and the corrected coordination suite passed all 23 tests.

The browser exercise uses two synthetic users with real local Supabase Auth sessions. The first requests a section-weight change. The second applies it. The test reads the database before and after approval, checks the duplicate review and all 17 validated references, and verifies the worklist fits a 390 px viewport. See [the capture script](../../scripts/capture-db-contracts.mjs) and [the screenshots](../evidence/FS_DATABASE_CONTRACTS).

## Migration Notes

The migrations follow the current finance migrations in version order. Historical references are retained when a key cannot initially be validated. The operations are transactional and the main constraints and index changes use bounded lock waits. For an aborted deployment, PostgreSQL rolls back the active migration. A forward correction should restore the prior routine or policy definitions from the audited deployment and keep review and audit history.

The hosted catalog review was read-only. At that check, the hosted system still exposed two quote conversion signatures and the legacy maintenance-expense reference lacked a foreign key. The ledger includes split migration entries, so hosted reconciliation and application acceptance require a release rehearsal against the exact deployment candidate.
