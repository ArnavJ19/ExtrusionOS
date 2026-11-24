# FABLE Batch 5

19 November 2026. Batch 5 selected ten recommendations. FS-116 is implemented with local database acceptance and hosted release pending. The other nine advanced and remain partial. The [batch results](FS_BATCH_5_RESULTS.json) record the changed files, tests and remaining acceptance conditions for each item.

Development started from `3bd03b48246eba90ac7ea7d8d4720d2b899aceab` in the existing detached `codex/v1` worktree, where the batch changes are local and uncommitted. The root reference was `5fbfae8b44cf65b24566b8570e63384c40cd6798` at selection and advanced independently to `a9bbaa1e266acfa8e738e847dcdf70de382bc105` by close-out. The complete roadmap is `FABLE_SUGEGSTIONS.md` in the repository root. Its SHA-256 matches the tracker.

## Implementation

| ID | Recommendation | Gap | Local result | Status |
| --- | --- | --- | --- | --- |
| FS-03 | Continuous integration that blocks bad merges | A failed check could stop later checks from reporting. | Application checks, test layers, dependency audit and native PostgreSQL now run independently. All feed the same PR release gate. | Partial |
| FS-08 | One stock ledger for every material | Maintenance had a separate stock figure and no workflow to reconcile it. | Spare issues, audited returns, and independently approved physical counts post to the existing stock ledger. An intervening movement invalidates a pending count. | Partial |
| FS-43 | A policy and permission test matrix | The local matrix lacked cases for maintenance, attachments, energy, commercial records, catalog and drawings. | The matrix covers command permission and direct write refusal, with focused checks for saved report visibility and drawing upload ownership. | Partial |
| FS-89 | Move every browser-side write to the server | Maintenance, commercial, catalog and drawing screens wrote directly from the browser. | Their writers now use audited, session-scoped commands. The lint inventory fell from 27 calls to four. | Partial |
| FS-108 | Faster, layered test suite | Replaying the whole schema in test files consumed time and CI used one test command. | Unit, database and browser layers run independently. Test fixtures load independent copies of one fingerprinted PGlite template per run. | Partial |
| FS-109 | Merge the two billet models | A purchased billet could change source, and a reconciled lab request could be deleted. | The purchased source key is immutable and reconciled lab history is retained under the existing quality lock. | Partial |
| FS-113 | A real key from production job to order line | Reducing an order line after planning could leave jobs and stock overcommitted. | The order-line edit and job guard share the same commitment calculation. Legitimate split jobs keep their keyed quantities. | Partial |
| FS-116 | Turn the important soft references into real keys | Breakdown expenses and spare issues lacked complete company-scoped source keys. | Four foreign keys protect the two spare and two maintenance expense references. Expense keys derive from the breakdown writer's recorded source. Legacy discrepancies appear in Data Health. | Implemented locally |
| FS-117 | A registry for type-and-id links | Machine, breakdown, company and payment links were missing. Document and communications sources lacked shared checks. | New drawing links are validated on commit and included in Data Health with regular documents, technical documents and outbound messages. Payment links resolve to the existing detail page. | Partial |
| FS-133 | Pull stray arithmetic back into the calculation library | Maintenance and meter previews needed to agree with the stored expense and movement amounts. | Shared decimal arithmetic supports maintenance, receipts and meter previews. PostgreSQL derives energy costs from recorded quantities and rate. | Partial |

## Workflow Details

The maintenance workspace submits through `lib/actions/maintenance.ts` and `save_maintenance_record`. The command binds each retry key to the actor, request kind and payload. An issue can be reversed with a reason through `reverse_maintenance_spare_usage`. `submit_maintenance_spare_count` captures the observed and recorded quantities, and `decide_maintenance_spare_count` requires a second person and checks the movement count before posting an adjustment.

The production edit and planning guards use `private.fs_order_line_commitments`. The reference inventory runs through `get_fs_reference_health` and retains legacy maintenance links requiring operator review. The document triggers use `private.fs_check_entity_reference` for the source record. `technicalDocumentAttachmentAction` takes the request and source information through the same session-scoped SQL command for technical attachments and delivery proof.

The maintenance form and server action use `maintenanceChargePaise` and `maintenanceSpareThousandths` from `lib/calculations/maintenance-amounts.ts`. These share fixed-decimal parsing with receipt allocation. The count submission rejects quantities beyond three decimal places and stores the decision separately from the movement.

## Release And Verification

| Migration | Database behavior |
| --- | --- |
| `20261118124500_fs_batch5_maintenance_commands.sql` | Authorizes and deduplicates maintenance commands, checks bill ownership, and posts the breakdown, expense and spare issue in one transaction. Revokes direct client mutations of the maintenance tables. |
| `20261118124600_fs_batch5_maintenance_stock_ledger.sql` | Adds company-scoped references for spare use. Records provisional openings, spare issues and returns in the existing movement ledger. |
| `20261118124700_fs_batch5_production_source_integrity.sql` | Preserves purchased billet identity and linked lab evidence. Reuses the job commitment calculation when editing order-line quantities. |
| `20261118124800_fs_batch5_maintenance_entity_links.sql` | Registers new link targets and checks references from regular and technical documents at commit. |
| `20261119150500_fs_batch5_maintenance_expense_references.sql` | Derives the expense reference from its recorded maintenance source. Exposes unresolved legacy references in Data Health. |
| `20261119150600_fs_batch5_spare_count_reconciliation.sql` | Preserves submitted counts and decisions. Posts the adjustment once after independent approval and refuses counts made stale by movements. |
| `20261119150700_fs_batch5_technical_attachment_commands.sql` | Issues private attachment paths and records technical and dispatch evidence through a session-scoped command. Protects the new upload namespace from client overwrite or deletion. |
| `20261119150800_fs_batch5_energy_commands.sql` | Makes source registration, readings and rate updates audited commands. A reading and its expense post in the same transaction. Rate edits check the displayed value against the current record. |
| `20261119150900_fs_batch5_profitability_acknowledgement.sql` | Allows finance roles to acknowledge an alert through one company-scoped command. Records the first successful acknowledgement in the audit trail. |
| `20261119151000_fs_batch5_commercial_commands.sql` | Saves the analysis and quotation draft together, checks status changes, and authorizes and audits template, paused-trigger and manual log creation. Validates company-scoped links. |
| `20261119151100_fs_batch5_saved_reports.sql` | Validates report configuration and date ranges, derives creator and company, and preserves existing report visibility. |
| `20261120153000_fs_batch5_catalog_ownership.sql` | Validates and audits profile and branch creation, completes catalog CSV jobs with their records in one transaction, and revokes direct table mutations. |
| `20261120153100_fs_batch5_drawing_registration.sql` | Checks the private file and linked record, allocates the drawing number under lock, and records the draft and audit. Protects the new Storage namespace and revokes direct drawing table mutations. |

Release the maintenance, attachment, energy, profitability, quotation, WhatsApp and report screens alongside their command migrations because those migrations revoke writes used by the older client and quotation API. The combined replay uses the recorded hosted order, then the local stages. Check the actual migration ledger and reference census again at release. The initial spare stock figure remains provisional until reconciled against observed stock.

The attachment command derives the company and uploader from the session. It checks the die, profile or dispatch, the private object's owner and file metadata, and writes the document and audit in one transaction. The form can retry a lost confirmation using the same upload and record ID. The retired automation editor's three unused writes were removed. The database keeps legacy rules and simulation history.

The AlExMS read-only catalog confirmed a private 10 MB documents bucket with name, owner, owner ID and metadata fields, and both Storage path helpers. The hosted bucket had no document objects and omitted both CAD types offered by the form. The local migration preserves the allowed formats and adds the registered DXF and DWG types. The browser normalizes a generic CAD type before uploading. [IANA media type registry](https://www.iana.org/assignments/media-types/#image)

The AlExMS read-only ledger contains 308 applied migrations through Phase 4. A later aggregate check found 15 validated reference targets, zero maintenance expense pointers, and zero orphaned spare uses. The root Phase 4 unit and SQL checks passed 22/22. The tracker records their pre-existing implementation evidence separately from the selected Batch 5 work.

| Verification | Observed result before the attachment follow-through |
| --- | --- |
| `npm test` | 3,491 passed of 3,492. The only failure was a Windows error opening a screenshot in the OneDrive checkout. The complete NOV batch 10 browser file reran outside OneDrive and passed 6/6. The Batch 5 maintenance cases passed at 375 and 1,280 px. |
| `npm run lint` and `npm run typecheck` | Passed. ESLint reported six existing warnings. |
| `npm run build` | Default Turbopack build passed and generated 266 static pages. |
| `npm run test:replay` | PGlite applied all 329 files, including two baselines and 327 migrations. |
| `npm run test:postgres` | PostgreSQL 17.12 replayed both baselines and 327 migrations. Tests verified access under 17 local identities, rejected 1,530 direct mutations and passed 306 Storage database policy checks. Simultaneous maintenance retries posted one breakdown, expense and spare issue. |
| Combined migration history | 342 migrations and two baselines replayed, with 17/17 checks passing. |
| Dependency audit | The production-only audit passed with zero findings. The full audit failed with 14 high and six moderate findings in existing development dependencies. |
| Signed-in staging | Unavailable because staging E2E is disabled. The role and browser tests use synthetic identities. Actual uploaded bytes, hosted authentication and factory operations remain unverified. |

The [batch results](FS_BATCH_5_RESULTS.json) provide the evidence locations, exit codes and SHA-256 for each migration. The final check compared 765 original evidence and build files and restored 135 regenerated files from their saved copies. The generated copies are retained with the verification logs.

The settled attachment follow-through passed 47 focused checks, including the DXF registration retry at 375 px and dispatch proof capture at 1,280 px against replayed SQL. The browser fixture models Storage object metadata. PostgreSQL 17.12 replayed 328 migrations and passed the expanded role matrix, including 1,581 direct write refusals and 119 write command checks. Two simultaneous attachment registrations created one document and one audit. The combined history replayed 343 migrations and passed 11/11 focused checks.

The settled `npm test` passed 3,495 of 3,495 tests across 379 files, with zero failures, skips or cancellations. The SHA-256 of 2,043 source and configuration files matched before and after the run. The specialist test saved 21 screenshots outside the synced checkout and passed. Lint, typecheck and the Turbopack production build passed, with six existing lint warnings and 266 static pages generated. Standalone PGlite replay applied all 330 files, with zero failures.

The final preservation pass verified 765 original evidence and build files and restored 123 regenerated files. The final logs, source manifests and generated copies are linked from the batch results.

## Energy And Finance Follow-Through

`applyEnergyCommandAction` validates the source, meter and rate inputs with the shared schema. `apply_energy_command` derives the company and actor, calculates from PostgreSQL decimals and reuses the existing expense trigger. A new source and its first reading either post together or roll back. The preview shares fixed-decimal parsing. A reading with no production basis retains a null cost per kg, and the existing expense lock refuses an edit that would rewrite approved spend.

The energy page saves rate changes only after an explicit action. Stale rates require refresh and review. The profitability page updates its alert after `acknowledgeProfitabilityAlertAction` confirms the database result. An exact retry after a lost response records the same acknowledgement once.

The read-only AlExMS catalog confirmed the amount precision, source uniqueness constraint and existing expense and audit triggers. Both new commands remain local. The focused checks passed 43/43, including the two energy layouts, the finance dashboard retry and the approved-expense refusal. The combined history replayed two baselines and 345 migrations and passed its four focused cases. Native PostgreSQL 17.12 replayed two baselines and 330 migrations. It rejected 1,734 direct mutations across 17 local identities, passed 153 command permission and input checks and passed 306 Storage database policy checks. Two overlapping energy saves posted one reading, expense and audit. Repeated alert acknowledgements recorded the first authorized actor once.

On the settled source, `npm test` passed 3,500 of 3,500 tests across 383 files, with zero failures, skips or cancellations. All 2,052 source and configuration fingerprints matched at start and finish. Lint reported zero errors and five existing warnings. Typecheck and the Turbopack production build passed, with 266 static pages generated. Standalone PGlite applied all 332 files. The first test attempt was stopped after lint identified an energy declaration-order error. The final run includes the correction.

The specialist browser case passed and saved 21 screenshots outside OneDrive. The preservation pass checked 765 original evidence and build files and restored the 121 files regenerated during verification. The generated copies, checksums and logs are indexed in the [batch results](FS_BATCH_5_RESULTS.json).

## Commercial Write Controls

The quotation endpoint recovers a completed analysis by request ID before recalculating it. `record_quotation_assistant_analysis` commits the interaction, draft and audit records together. It checks the customer, suggested profiles and prior quotations against the active company. `mark_quotation_suggestion` compares the current status with the form's displayed value. The form shows a newer saved status when the operator's copy is stale.

`save_whatsapp_record` derives company, actor and time from the session. Sales staff can log manual activity. Owners, admins and sales managers can register draft templates and paused triggers. Related records and templates must belong to the company. Owners and admins can attach payment and invoice references. Existing campaign flags remain historical values and the registry labels them accordingly. The command creates no provider work.

`save_report_configuration` validates columns, grouping, filters and dates against the report source. Calculated payment amounts are available as output columns. Filters and grouping offer database columns. Private and owner-only visibility use the existing database policies. The browser updates its list after a confirmed save and can retry a lost response without creating a second definition.

The read-only AlExMS catalog confirmed RLS and existing write grants on the six commercial tables, the same 17 report sources and the existing quotation audit triggers. The final focused commercial run passed 59/59. Lint, typecheck, build, standalone replay, combined replay and native PostgreSQL passed on that source. The full application run was interrupted at the user's pause after 2,186 top-level checks were recorded. The full suite produced no terminal summary or exit receipt. All 2,059 source fingerprints matched at recovery. The preservation check verified 765 originals and restored 125 regenerated files.

## Catalog And Drawings

The profile and branch forms and their CSV imports use `create_catalog_records`. PostgreSQL derives company and actor from the session. Profile edits continue through the revision command, and blank optional measurement fields now save as null. The API binds each catalog import to the same job across a retry. A row validation or database constraint failure rolls back the entire catalog batch. The records, completion count and audit are committed together.

Drawing registration checks the company and actor, source link, private object ownership, file size and declared media type. It uses the existing locked allocator, including previously issued numbers. The new drawing namespace restricts inserts to the uploading actor and protects registered evidence from authenticated replacement or deletion. The migration extends the existing private bucket to support the form's 25 MiB limit and CAD media types. Optional file-free records remain available. The registry now includes drawing source checks and Data Health visibility.

The read-only AlExMS catalog showed the drawing bucket is private, allows 10 MiB and omits the offered CAD media types. Both new migrations remain local. The focused replay passed both SQL cases. All four workflows passed in Chromium at desktop and phone widths, including retry after a dropped response, atomic CSV rejection and a single drawing object and audit.

Native PostgreSQL 17.12 replayed two baselines and 334 migrations. The matrix denied 2,193 unauthorized writes under 17 identities and completed 289 write-command checks and 306 Storage policy probes. Two profile import retries created one set of records and one completed job. Two branch retries saved one branch and one audit. Independent drawing saves allocated two distinct numbers and wrote both audits. The disposable instance was stopped after verification. The combined history replayed 349 migrations and passed all five cases.

Lint passed with five existing warnings. Typecheck, the 266-page production build and all 336 standalone replay files passed. The first full run passed 3,512 of 3,513 tests. Its one failure was an Autopilot HSN test using the retired profile insertion grant. The fixture now uses the catalog command and checks the same default and accounts backfill behavior. Its targeted file passed 25/25.

The corrected `npm test` run passed 3,513 of 3,513 tests across 388 files, with zero skips or cancellations. All 2,077 source and configuration fingerprints matched before and after. The specialist browser cases saved 21 screenshots outside OneDrive. The preservation check verified 765 originals and restored the 127 files regenerated by the checks. Verification logs, checksums and preserved copies are indexed in the [batch results](FS_BATCH_5_RESULTS.json).

Signed-in staging is disabled. The local Docker engine was unavailable when checking the dedicated Supabase acceptance project, so signed-in checks and actual Storage uploads remain pending.

## Remaining Work

Factory acceptance requires signed opening balances, source-document reconciliation, and the remaining custody models. Four direct browser table writes remain across two files. These are the enterprise task and notification controls and two mutations in the shared operations form. Storage API acceptance needs to cover real uploads and authorized handling of unregistered objects. The remaining role coverage, duplicate billet retirement, multi-line attribution, polymorphic sources and formula audit also remain open. GitHub reports no branch protection or ruleset enforcing the release gate on main. The development dependency audit reports 14 high and six moderate findings. The production-only audit reports zero findings.

For manual acceptance, log a maintenance breakdown with a bill and a spare issue, confirm the approved expense and machine lockout, reconcile the bin with a second reviewer, and open the cost record's breakdown link. On the production side, try to reduce an order line below two split job allocations and check that a purchased lot with an unresolved laboratory decision stays held.

For energy acceptance, log a reading against a configured source and compare the saved quantity and cost with the linked expense. Confirm that a zero quantity produces zero cost and a missing production basis stays blank. Approve an expense and try to revise its reading rate before reopening the expense. For the profitability workflow, acknowledge the same alert twice with an authorized account and confirm that the first actor remains in the audit history.

In a dedicated test tenant, analyze a synthetic request and review the draft from two sales sessions. Save a draft template and paused trigger. Record synthetic manual communication with a source record and verify the logged actor. Save a private report, then verify that an unrelated sales manager in the same company cannot read it.

Create and revise a profile with optional measurements blank. Import a branch CSV, verify the completion count and retry the same submission after dropping its response. Upload a PDF and a CAD file from authorized roles, check the preview and download, and confirm the links and audit entries. Verify that a separate tenant cannot retrieve the files.

| Next candidate | Work to prioritize |
| --- | --- |
| FS-89 | Move the enterprise task and notification writers with their shared consumers. Reconcile the operations form with root's foundry receiving work before moving its last two writers. |
| FS-109 | Review purchase and heat identities with actual records, then move the remaining billet consumers. |
| FS-08 | Apply the signed movement model to remaining material and custody workflows once openings and ownership are verified. |
| FS-43 | Extend the role matrix to the remaining sensitive data and Auth and Storage paths. |
| FS-113 | Attribute production output and packed stock to the correct order-line allocations. |
| FS-117 | Check remaining document, activity and event sources through the shared registry. |
| FS-133 | Verify costing, recovery and reporting formulas against the database and generated documents. |
| FS-108 | Exercise allocation, completion and dispatch in independent sessions and replace inherited text-only checks with behavior tests. |
| FS-06 | Exercise owner session revocation and MFA reset once provider operations and an authenticated test tenant are available. |
| FS-03 | Resolve development advisory findings and require the PR gate on main once GitHub configuration is authorized. |

The [progress tracker](FS_PROGRESS.json) retains the prerequisites for each follow-on. Across all 139 recommendations, 9 are implemented, 5 verified existing, 18 partial, 3 blocked, 1 superseded and 103 not started.
