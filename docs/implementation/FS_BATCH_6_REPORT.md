# FABLE Batch 6

Work began on 20 November and resumed on 22 November 2026. The roadmap numbers its phases from 0 to 5. This batch continues the ten recommendations identified in the Batch 5 development tracker. The development checkout is `.worktrees/codex-v1`, detached at `3bd03b48246eba90ac7ea7d8d4720d2b899aceab`. The separate root checkout was observed at `1e0a193cef6f728fb1a153d6fe660df601f13477`.

Ten recommendations were selected. All ten remain **PARTIAL**. No complete parent recommendation was promoted, newly verified as existing, or reclassified as blocked. The original roadmap inventory and earlier evidence remain in `FS_PROGRESS.json`.

## Implementation

| ID | Previous gap and changes in this batch | Verification and remaining acceptance |
| --- | --- | --- |
| FS-03 | Added two independent-session checks to the PostgreSQL replay that feeds the existing PR release gate. | The production dependency audit reported zero findings. The full audit reported seven moderate findings and zero high or critical findings. GitHub reported no active rules for `main` and returned `Branch not protected` for branch protection. Requiring the release gate is still pending. |
| FS-06 | The invite route records an actor-scoped in-app notice through `record_invite_notification`. It identifies the saved invitation and links to Access control. Provider delivery status stays in the existing email response. | SQL verifies authorization, replay, recipient isolation and the safe notice link. Provider session revocation, MFA reset and signed-in acceptance remain open. |
| FS-08 | Editing packaging material metadata preserves the current balance. An intentional balance change compares the balance displayed when the form opened before saving. Existing receipts and movement triggers retain ownership of their effects. | The action test covers a receipt arriving after the form opened, deliberate adjustment, and denied roles. Signed openings, physical reconciliation and custody coverage remain open. |
| FS-43 | Extended the role matrix for direct task and notification mutations and five command entry points. Closed application-role truncate grants on both tables and added a schema contract that also checks the service role used for invite acceptance. | The enterprise SQL case covers allowed actions, inactive users, cross-company and cross-dealership refusal, per-user reads and shared-comment audiences. Coverage across all application roles, RPCs and hosted Storage remains staged. |
| FS-89 | Moved all four inventoried browser table mutations to server actions. Task creation, status updates and publishing notifications use audited SQL commands. The task API and invite and dealer comment producers were migrated with the table grant closure. The shared operations form uses the session and its per-module validation schema. | The lint exception list is empty. Browser coverage exercised task response loss and retry at 375 and 1,280 px. Nine older operations tables still use authenticated RLS writes behind the server action. Their grants need coordinated closure with the other writers and the separate foundry receipt work. |
| FS-108 | Added executable checks for audited work, stock and bundle attribution, receipt evidence and retries. The native runner includes a simultaneous task retry and competing production saves against one order line. The Storage matrix now checks all identities in one database session per bucket. | The production tests exercise the existing save command. The customer form fixture verifies the server action, double-click protection and lost-response behavior. Independent physical billet allocation, completion and dispatch races, plus the remaining source-text tests, are still open. |
| FS-109 | Accepted incoming receipts can supply a keyed certificate disposition and verified billet length to the existing purchased-lot reconciliation. The operation fills missing evidence and links the counted lot in one transaction. Reversed receipt evidence holds subsequent physical use and appears as an incoming hold on the review screen. | SQL checks rejected certificates and wrong lengths, rollback, idempotent retry, one unchanged physical billet and a reversed acceptance. Real purchase and heat identities and retirement of the aggregate lot model remain open. |
| FS-113 | Added optional exact job-line keys to newly attributed production stock and directly packed bundles. The existing packing canonicalizer still derives the commercial line and rate. The job panel links to recent stock and packed evidence. | Stock and packing tests cover the same-profile two-line case, immutable stock attribution, source key retention and measured kg. Historical records without verified keys remain visible for review. Multi-line output allocation and historical repair remain open. |
| FS-117 | Manual task sources use the shared entity registry. Dealer comment notices use the canonical dealer-order source, stay in the transaction and carry a preview only for a shared comment. | SQL verifies canonical aliases, unresolved or unknown sources, and both comment audiences. The remaining producers and nightly stale-link checks are still open. |
| FS-133 | The shared receipt calculator now multiplies and adds decimal quantities without rounding through floating-point intermediates. The operations action applies it to packaging purchases and legacy metal receipts. | Independent decimal fixtures check half-paise boundaries. The calculation library returns 3.02 for a quantity of 3 at a rate of 1.005. Packaging purchases still store the rate to two decimal places. Rate storage, report, recovery and costing formulas still need reconciliation. |

## Release and Data

The three migrations preserve historical stock, packing and billet records. The worktree includes prior uncommitted development stages. The root advanced independently to `8a691bf937d3aa1f7b608e4904d39cf849ab5856` on `feat/foundry-scrap-receiving` with changes to the shared operations form and its module configuration. The local `main` commit `5fbfae8` is outside the detached development HEAD's ancestry. A release needs to reconcile the source and hosted migration order before publishing the database and corresponding application together.

- [`20261120210000`](../../supabase/migrations/20261120210000_fs_batch6_enterprise_work.sql) adds task and notification commands, request replay, in-app invite notices and shared-comment delivery. Apply it after the Batch 5 command receipt schema. Application-user table writes close in the same migration. The separate invite-acceptance route uses its existing server-only service role.
- [`20261122100000`](../../supabase/migrations/20261122100000_fs_batch6_production_attribution.sql) links production stock and direct packing rows to the exact job allocation. Existing unproven rows retain empty provenance fields. Keep the existing packing lineage canonicalizer in the release sequence.
- [`20261122101000`](../../supabase/migrations/20261122101000_fs_batch6_receipt_billet_identity.sql) links the canonical purchased billet lot to a current incoming certificate disposition. The previous lab and physical use guards remain in the write path.

The read-only AlExMS catalog reported PostgreSQL 17.6 and 343 migrations, ending at `20261122144500`. The new task command, the production stock order-line column, the billet receipt disposition column and the Batch 5 command receipt table were absent. RLS was enabled on the checked tables. The hosted `tasks` and `notifications` tables retained direct authenticated `INSERT` and `UPDATE` privileges. Signed-in staging is disabled. No migration was applied to AlExMS, and there was no deployment, Git commit, push or merge.

## Quality Gates

| Check | Result |
| --- | --- |
| `npm run lint` | Passed with zero errors and five existing warnings. |
| `npm run typecheck` | Passed. |
| `npm run build` | Passed with Turbopack in the development checkout. It generated 266 static pages using synthetic local build settings. The isolated copy failed because its dependency junction crossed Turbopack's filesystem root. |
| `npm run test:replay` | Passed all 339 files, including two baselines. |
| Combined migration history and Batch 6 cases | Passed three SQL cases over 352 migrations. The 11 focused Batch 6 checks passed on the final source, including the three SQL cases, 375 and 1,280 px browser workflows, operational writes, and paise boundaries. |
| Focused application regressions | Passed 42 checks on task and invite handling, record saves, receipt arithmetic and related dispatch and order flows. Chromium also passed the enterprise workflow at 375 and 1,280 px. The final customer browser and task and notification privilege check passed all 18 focused cases. |
| `npm run test:postgres` | Passed on PostgreSQL 17.12 with two baselines, 337 migrations and the final schema contracts. The role matrix refused 2,295 direct mutations. The Storage matrix passed 306 policy assertions for 17 identities over three buckets. Separate sessions committed one task and one creation audit. A competing 60 kg production save waited for its peer and was refused after the first 60 kg committed. A 40 kg retry used the remainder. The disposable cluster shut down cleanly. |
| `npm audit --audit-level=high` | Passed with zero high or critical advisories and seven moderate development advisories. `npm audit --omit=dev` reported zero findings. |
| Logged-in staging and actual Storage API | Unavailable. The staging test flag is disabled and the local Docker engine is unavailable. |

All 14 initial application checks and all 10 baseline database checks passed. The previous full application repeat passed 3,520 of 3,522 tests. Both failures were customer browser fixtures that still used the retired browser writes. The corrected fixture and assertions pass in isolation. The initial native runs timed out in the inherited Storage SQL matrix. After grouping the assertions by bucket, the native run passed on the final migration set. The final application repeat uses the same migrations and the corrected browser fixtures.

## Operator Acceptance

1. As an owner, create a task for an active staff member and retry after dropping the response. Confirm the task and its audit appear once. Mark a targeted and a broadcast notification read from their respective recipient sessions.
2. Create a shared comment and a factory-only comment on a dealer order. Verify the former reaches the dealer's inbox and the latter stays internal.
3. Open a packaging material edit, receive stock in a separate session and save a metadata change. Confirm the receipt's quantity remains in the balance. Retry an intentional adjustment using the old balance and confirm the form requests a refresh.
4. In a staging receipt with an approved certificate, verify the measured billet length and counted kg before mapping. Check that a wrong certificate or differing lot is refused, and that a reversed acceptance holds later use.
5. Plan two jobs against the same order line. Post approved surplus and prepare a direct bundle. Follow their job and order-line keys and compare measured weights against the original records. Review historical unresolved lines with the responsible supervisor.

## Next Candidates

| ID | Work that can follow this batch |
| --- | --- |
| FS-89 | Move the other legacy table writers through audited commands, then close table DML grants alongside the matching foundry release. |
| FS-03 | Require the existing release gate on `main` under an authorized GitHub configuration change and verify a failing check blocks a merge. |
| FS-06 | Verify supported provider session revocation and MFA reset with privileged, ordinary and suspended accounts on a dedicated test project. |
| FS-109 | Reconcile real supplier documents and physical lots, then transition the remaining laboratory and release consumers. |
| FS-08 | Have stores sign opening counts and reconcile packaging, finished stock and their custody movements before switching balance authority. |
| FS-113 | Add explicit per-line output quantities at completion and carry them into packing. Historical assignment needs reviewed production evidence. |
| FS-43 | Extend the matrix to remaining business and portal roles, and exercise actual Storage API boundaries once the test project is available. |
| FS-117 | Register additional document and event producers with their access rules, then check for stale references. |
| FS-133 | Reconcile the remaining reported calculations with stored numbers and printed documents. |
| FS-108 | Add independent-session physical allocation, completion and dispatch cases using existing race fixtures. |

The development tracker contains 139 items. Counts are 9 implemented, 5 verified existing, 18 partial, 3 blocked, 1 superseded and 103 not started.
