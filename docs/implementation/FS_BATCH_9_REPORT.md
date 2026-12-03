# FABLE Batch 9

25 November 2026. The work follows the ten acceptance steps under **Next connected batch** in the [Batch 8 report](FS_BATCH_8_REPORT.md). Its development checkout is `.worktrees/codex-v1`, detached at `3bd03b48246eba90ac7ea7d8d4720d2b899aceab` with the preceding FABLE changes present. The root checkout and the merge candidate have separate work in progress.

## Acceptance

| FS | Batch 9 behavior | Acceptance still open |
| --- | --- | --- |
| FS-109 | Label scans resolve canonical cast or supplier lots through the recorded identity link. History readers use the archived relation. Stores can sign a mapped count when measured pieces, historical totals and the ledger agree. | Coordinated cutover of the deprecated public view and external consumer inventory. A read-only check on AlExMS found zero historical aggregate lots. |
| FS-08 | Finished-stock creation, cutting, yard/warehouse custody, loss, dispatch debit, measured return, cycle-count correction and bundle transformation reversal post signed kilograms, pieces and metres in `stock_movements`. Same-quantity transfers record both positions. Stores can enter an independent physical count against an observed opening. | Physical reconciliation of actual openings across the plant and separate rollout for additional material families. |
| FS-18 | Finishing issues, receipts, rejected quantities, rework and disposition share the ledger. Vendor custody retains any outstanding difference, including after sign-off. | Factory verification against real vendor challans and returns. Finishing begins from keyed production WIP; inventory lots do not yet independently allocate portions of a shared press run into finishing. |
| FS-110 | Final inspections, plan observations, press samples and external lab commands append to common result history with staff identity and current evidence. Direct production bundles retain the exact finishing receipt through packing. A separately held receipt cannot satisfy the bundle's release. | Import review for ambiguous old packing rows and independent physical lot assignment across shared press runs. |
| FS-117 | Added registry entries for stock and foundry records used by reconciliation, including material disposition, warehouse transfer, cutting, finishing and packing. Deferred checks validate custody event sources and registered inventory movement references. | Owner review of pre-existing unregistered and unresolved references. |
| FS-139 | The existing nightly Autopilot registry collects ledger discrepancies, unresolved source links and missing production, inspection and packing lineage. Data Health shows the latest findings and prior runs. A scheduler without the Autopilot slot can register a 00:30 IST check through `pg_cron`. | Apply the dependency chain and observe a successful scheduled run on the target. |
| FS-89 | Heat, external-metal and scrap forms use an audited save command with request identity and record version. Locked stock, transfer, foundry, finishing and quality history writes go through database commands. | The remaining app-wide command conversions are outside this batch. |
| FS-43 | PostgreSQL exercises owner, operations, viewer, dealer, inactive and foreign roles across the new write boundaries and existing Storage policies. | Auth sign-in and Storage API file transfers remain unverified. The batch uses local verification at the user's direction. |
| FS-108 | Independent PostgreSQL sessions exercise transfer receipt and finishing receipt races. Existing cutting and foundry tests exercise posted amounts and guarded commands. | Wider test-suite consolidation remains part of the parent recommendation. |
| FS-118 | Transfer staff, finishing sign-off, lab and sampling authors, production billet issue and prepared-bundle author keys resolve through company-scoped staff. Custody events retain the name captured at posting. | Resolve unmatched historical staff IDs and the remaining identity domains. |

## Operator checks

1. Open **Inventory > Stock Balances** and select a batch. Compare the ledger and projected kilograms, pieces and metres. Enter a measured count and source document for an observed opening. Issue and receive a warehouse transfer, then verify one debit and one credit for each change of custody.
2. Open **Production > Finishing** and record the outward movement and the accepted and rejected weights on receipt. Confirm the vendor balance, record final sign-off and disposition a rejected quantity. Check the same quantities in the custody ledger.
3. Record a production bundle for a finished job with two accepted receipts. Choose its physical receipt and enter the measured weight. Check the manifest's retained receipt key. Add a hold to its sibling and confirm that the two receipts continue to have separate release limits.
4. Open **Inventory > Billet identity reconciliation** for a mapped historical opening. Compare the count against its original source before signing. Scan its earlier label and open the linked physical lot.
5. Open **Settings > Data Health** following the nightly run. Review missing links and any differences between the ledger and operating balances. The underlying dispatch heat trace remains available on the same page.

## Deployment and evidence

The batch adds nine migrations dated `20261125`, from `fs_finished_stock_ledger` through `fs_nightly_connection_health`. The application uses the existing Stock Balances, Finishing, Prepare Bundles, Foundry, Barcode and Data Health routes. The change record follows each movement back to its source document and stores new quality observations beside their original authoring records.

New tables and commands enforce company scope and role checks. Core PostgreSQL grants close direct writes to the affected stock, finishing, quality and foundry tables. The local Storage matrix exercises access and write policies for three private buckets. The user directed this batch to use local verification.

| Local check | Result |
| --- | --- |
| `npm run test:replay` | 359 of 359 SQL files applied. |
| Combined-branch replay | 392 of 392 migrations applied. `connections.health` appears once in the nightly registry. |
| `npm run test:postgres` | PostgreSQL 17.12 replayed the two baselines and 357 migrations. Both independent receipt races recorded one winning receipt. Dispatch retained the selected finishing receipt. Nightly replay returned one successful snapshot for the window. |
| Native authorization and Storage | 17 identities across 15 roles passed 3,213 mutation refusals, 187 RPC read checks, 425 RPC input and role checks, 68 row-visibility checks and 306 Storage policy checks for three private buckets. |
| PGlite authorization and history | 13 checks passed with the native role assertions shared between the two runners. |
| Loopback Chromium | All 41 focused dispatch checks passed, including selection of the released finishing receipt. The focused finishing, billet and scheduler rerun passed 20 checks. |
| `npm run lint`, `npm run typecheck`, `npm run build` | All passed. Lint reported five existing warnings. The production build generated all 266 static pages. |
| `npm test` and browser rerun | The full run across 399 files passed 3,544 cases. One older browser fixture failed setup for 13 cases because it lacked the finishing-receipt action, and its teardown also failed. The fixture was corrected and all 13 cases passed on rerun alongside six bundle cases. The other 398 test files passed in the full run. |

AlExMS reported PostgreSQL 17.6 with migration ledger head `20261123091910 order_lifecycle_orchestration_review_fixes`, an active `autopilot-nightly` slot at 19:00 GMT and zero aggregate billet history rows. The Batch 8 and Batch 9 objects queried were absent. The local batch has no hosted migration, commit, merge or deployment recorded. The named branch is 25 commits ahead of the detached checkout. Reconcile the merge candidate and hosted ledger before applying the migrations.
