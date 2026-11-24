# FABLE Suggestions Batch 4

18 November 2026. Development checkout `codex/v1` at `3bd03b48246eba90ac7ea7d8d4720d2b899aceab`. This batch resumes the ten conditional recommendations recorded at the end of the previous Codex batch. The active root checkout and Claude's Phase 5 work were preserved.

Ten recommendations advanced and all ten remain PARTIAL. The tracker retains all 139 recommendations and their previous evidence. Batch results list the files, tests and remaining acceptance criteria per recommendation.

## Implementation

| ID | Gap addressed | Working result | Remaining parent scope |
| --- | --- | --- | --- |
| FS-06 | Earlier reviews could look current after invitation expiry or a quarter rollover. | Owner review shows expired invitations and whether the current quarter's snapshot carries a signature. The signed payload includes the quarter and expiry state. | Provider session revocation, MFA reset and signed-in lifecycle acceptance. |
| FS-08 | Editing a base unit could invalidate the next ledger posting. Reconciliation balances had limited supporting detail. | Posted units are guarded in the database. Stores can open a paginated movement trail from the reconciliation list and inspect signed quantities and source references. | Full material and custody coverage, signed physical openings and balance authority. |
| FS-43 | The executable matrix omitted protected configuration writes and newer reconciliation reads. | The existing native and PGlite matrix now executes 1,224 denied DML checks and 136 RPC role checks across 17 identities. | The remaining tables, RPCs and buckets, plus hosted Auth and storage acceptance. |
| FS-89 | Company details, branding and financial defaults were saved in independent browser writes. | Profile, branding and operational controls use one atomic, session-scoped command. Repeated saves of the same values produce one audit, and the audit records field names. The two settings forms remove four legacy browser writes. | The 27 inventoried writes in 13 other client files and their upload boundaries. |
| FS-109 | The billet identity list did not expose the incoming or lab hold used by physical issue. | The issue guard and reconciliation list share the same decision. The list shows physical stores weight, unallocated kg and the latest relevant lab request. | Settlement of mapped and unmapped physical records, remaining legacy producers and readers, and full retirement of the duplicate model. |
| FS-113 | Source review missed discrepancies when an allocation row already existed. | The review shows missing or invalid keys, source order mismatches, missing allocations and quantity mismatches from the existing keyed projection. Started-job history remains protected. | Audited correction of historical identities and multi-line attribution to output, stock and packing. |
| FS-115 | Receipt weighing started in the general specialist flow and the document panel showed vehicle evidence without its separate metal quantity. | Receipt context preselects the purchase receipt in the existing weighing form. Dispatch retains its record workflow. The document panel shows its metal quantity alongside vehicle-load readings. | Approved weight-basis policy, scrap sale context and instruments. |
| FS-116 | Reference health stopped at ten historical examples. | Owners and admins can page through every unresolved record for each allowlisted constraint and open linked records where a detail route exists. Unmapped maintenance references have their own review results. | Authoritative maintenance parent and reconciliation of historical orphans. |
| FS-117 | Physical billet purchases, lab requests and weighing sessions lacked canonical entries. | Added three known record types and matched their installed routes in TypeScript. Deferred database checks apply to registered task and notification sources. | Registration and migration of the remaining domains and polymorphic consumers. |
| FS-133 | Receipt preview subtracted unrounded values while posting rounded each invoice amount. | The receipt form and submission use the same integer-paise calculation. Half-paise ties round per invoice, and invalid or excess amounts are rejected before submission. | Remaining financial, recovery and KPI formulas and shared formatter coverage. |

## Database and Release

- `20261118115204_fs_batch4_company_configuration.sql` adds `save_company_configuration`. The command checks the authenticated role, derives the company, locks the authoritative records, checks section fields and returns the saved settings identity. It preserves concurrent edits to an untouched shared logo.
- `20261118115944_fs_batch4_reconciliation_evidence.sql` adds authorized stock movement and orphan reads, protects posted units, shares the linked billet quality check, extends production source diagnostics and registers three source types. It preserves the existing operational posting and evidence records.
- `20261118120244_fs_batch4_quarterly_access_review.sql` includes the quarter and pending invitation expiry state in the existing immutable review payload. Older signed evidence remains readable, and the current snapshot has a new hash.
- `20261118133343_fs_batch4_close_company_configuration_writes.sql` revokes direct settings writes after production moves its settings, branding and operational controls to the RPC.
- AlExMS has the three Batch 4 feature migrations and the reference registry prerequisite. The application release, permissions migration and signed-in operator acceptance remain pending. [Hosted migration receipt](SUPABASE_FABLE_BATCH4_APPLY_2026-11-18.md)
- The earlier Phase 4 receipt had two transcribed SHA-256 errors. The Batch 10 and Phase 4 completion hashes now match both the original apply record and the committed sources. The combined replay uses the five recorded Phase 4 sources followed by the local evidence migrations.

## Verification

| Check | Result |
| --- | --- |
| `npm run lint` | Passed with six existing warnings. |
| `npm run typecheck` | Passed. |
| `npm run build` | Passed using the default Turbopack build and synthetic build credentials. |
| Focused SQL and unit suite | 28 passed, including transaction rollback, duplicate retries, company scoping, physical stock arithmetic, reference pagination and decimal boundaries. |
| Chromium settings forms | 2 passed, at 375 px for branding and 1280 px for the company form. The browser executes the actual forms, server action and replayed database through the synthetic session fixture. |
| PGlite developer chain | 322 files replayed, including two baselines. |
| Native PostgreSQL 17.12 | Baseline replay, schema contracts, role and storage matrices passed. Two simultaneous settings saves produced one audit. A stock-unit edit waiting behind a posting was refused. |
| Combined migration history | Two baselines and 335 migrations replayed. All seven Batch 4 checks passed on the combined history after exercising the existing second-person stock approval. The same seven checks passed on the development history. |
| Dependency audit | The full audit failed at the high threshold. It reported 14 high and 6 moderate findings in the existing development dependency tree. The production-only audit reported zero findings. |
| `npm test` | 3,485 passed, zero failures, cancellations or skips. The revised stock approval fixture was also rerun on both migration histories. |
| `npm run test:e2e:staging` | Unavailable. The isolated staging mutation gate refused execution because staging is disabled. |

Manual acceptance includes an owner signing a quarterly snapshot, an admin saving branding and operational controls, stores tracing a real stock movement and a held lot, production reviewing a mismatched order source, and dispatch and stores weighing their respective documents. Accounts should verify that the stored invoice allocations and on-account balance match the receipt preview. These workflows still require signed-in staging and the factory's approved operating inputs.

The run verified 349 original evidence images and two pre-existing build-state files and restored 147 files from their saved copies. The generated variants and the command logs are in the task's evidence directory.
