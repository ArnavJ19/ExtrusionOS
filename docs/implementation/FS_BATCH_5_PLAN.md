# FABLE Batch 5 acceptance plan

18 November 2026. The development worktree is detached at `3bd03b48246eba90ac7ea7d8d4720d2b899aceab` and contains the prior local batch work. The root is at `5fbfae8`. The roadmap is `../../FABLE_SUGEGSTIONS.md` from this checkout, SHA-256 `c7a64d529734a139be1cb29c2da452653aa823ac63271a101db348fc60d3b3f6`.

| ID | Local acceptance for this batch | Dependency or parent acceptance |
| --- | --- | --- |
| FS-03 | The PR workflow runs the application build, dependency audit, test layers, and native migration replay with a required aggregate result even when a sibling check fails. | GitHub branch protection and the current development dependency audit require independent verification. |
| FS-89 | Maintenance schedules and breakdowns are server writes. A breakdown, charge, and spare issue either all post or roll back. Same-request retries return one result. Existing clients cannot edit those tables directly once the matching release is applied. | Other legacy writers and upload boundaries retain their own acceptance. |
| FS-08 | Maintenance spare issues and returns change the existing ledger and recorded balance by the same signed quantity. An independently approved physical count reconciles discrepancies. Pending counts become stale after stock activity. Registration and old balances carry provisional opening evidence. | Signed openings, ownership/custody, and the remaining physical stock models. |
| FS-109 | A concurrent quality change cannot leave the mapped physical issue using a stale release. Unverified mappings still require reviewed evidence. | Physical source reconciliation and retirement of the legacy model. |
| FS-43 | Extend the existing executable role matrix to maintenance writes and stock evidence. Run both tenant and role-negative cases through the actual database gateway. | Existing FS-90 trust boundary. Full remaining table/RPC/bucket and hosted JWT/Storage coverage. |
| FS-113 | Prove key and quantity consistency between active job order allocations and their order lines. Keep split and historical records traceable. | Multi-line output attribution across stock and packing before full closure. |
| FS-116 | Protect spare-use links and give breakdown expenses a restricted foreign key derived from the expense writer's recorded breakdown. Admit the legacy pointer only when it agrees with that source. Preserve unresolved historical values in Data Health. | Apply along with the owning application release and rerun reconciliation before rollout. |
| FS-117 | Register and validate machine, maintenance and company references. Check registered targets on tasks, notifications, and both document tables. Show the target link where the route and access exist. | Remaining polymorphic producers/consumers need review. |
| FS-133 | Use one decimal contract for maintenance expense and spare quantities in preview and submission. Check half-paise and excess precision against PostgreSQL. | Broader application, reports, and calculation/formatting inventory. |
| FS-108 | Make the test layers independently runnable without dropping any file from the full suite. CI runs each layer. Build one schema template per run, isolate test copies, and reject stale migration inputs. | Existing FS-03 CI workflow. Review inherited text-only tests and unresolved real-role concurrency coverage. |

Start with the maintenance write and ledger transaction, its structural keys and role tests, then the billet and production controls. Check the release pipeline and full suite on the settled code. Staging, provider-level session/MFA administration, and signed stock openings require external inputs. FS-115's remaining approved weight policy and the overlapping root work take it out of this batch. Root changes scoped to FS-07, 51, 65, 75, 77, 79, 82, 125 and 132 are under separate development.

## Energy Write Boundary

Continue FS-89, FS-43 and FS-133 in the same batch. Move source registration, reading entry and both rate updates behind one validated database command. Match the existing owner, admin and production manager roles. Keep existing expense approvals and payment protections.

- Save the source, reading, audit and generated expense in one transaction. Retry the same request and verify a single reading and expense. Refuse a reused key with different evidence.
- Persist consumption and amounts derived from valid decimal inputs. Check a half-paise tie, missing production, measured zero and the existing source's unit. Keep the reading and its linked expense consistent after a rate edit.
- Refuse non-finite and over-precise quantities, foreign or inactive sources, stale edits and direct table mutations. Preview the form and exercise saved and refused states at phone and desktop widths.

The profitability alert uses the same write-boundary approach with the established finance roles. A repeat acknowledgement returns the existing outcome, retains the first actor in the audit and leaves other alert fields untouched.

## Quotation And Communications Acceptance

Continue FS-89, FS-43 and FS-117 in the same batch. The quotation API saves a draft and its analysis interaction together. A retry of the same request returns the committed analysis, and the status command checks the displayed state before changing it. Converted suggestions retain their status.

- Allow the quotation-assistant roles only while the module is enabled. Refuse foreign customers, foreign suggestions and invalid status transitions. Confirm that one save and one status change each produce their own audit history.
- Preserve draft templates and paused campaign triggers. A manual WhatsApp log records the actor, the server time and optional company-scoped references. It produces no provider job.
- Verify template, campaign and log retries, foreign and missing references, direct write refusals, and the existing sales access boundary. Register outbound sources with the link inventory, including payment records.

## Saved Report Acceptance

- Save a report with a valid source, columns, dates and filters under the signed-in creator. Check invalid fields, invalid date ranges, unavailable modules and owner-only visibility.
- Keep legacy purchase reports readable and let new payment reports select their calculated amount columns. Validate filter and grouping columns before storing a definition.
- Retry the same submission and confirm one definition and one audit entry. Query private and shared reports as each affected role.

## Catalog And Drawings

- Use one audited command for profile and branch creation from the forms and CSV imports. Preserve existing profile edits and master imports. Reject invalid measurements, foreign dies, forged identity and unauthorized roles. A failed CSV row leaves the whole creation batch unapplied.
- Register drawing metadata with or without a file. Check linked records, reserve a tenant-and-uploader path, and verify the private object's ownership, type and size. Reuse the existing locked document-number allocator and retain legacy drawings and their numbers.
- Recover lost confirmations without duplicate records, audits or uploads. Verify role grants, two native sessions, CSV job outcomes and the forms against replayed SQL.
