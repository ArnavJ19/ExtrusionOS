# FABLE Dispatch, Recall, Counts, and Scrap

The supplied delivery tables define the scope. The available catalogue is [FABLE_SUGEGSTIONS.md](../../../../FABLE_SUGEGSTIONS.md). The dispatch, finishing, stock, and trace dependencies are described in the [Batch 10 report](FS_BATCH_10_REPORT.md). The designated `.worktrees/codex-v1` checkout was already detached when work began.

## Implemented Workflows

| Requested scope | Local implementation |
| --- | --- |
| FS-126 and FS-19 | Approving a dispatch freezes its expected bundles. The loading screen accepts registered package QR labels and printed bundle tags, records the signed-in loader and time, and shows the expected, loaded, and missing bundles. A stock-batch QR is accepted only for an exact whole-bundle match. A reasoned unload preserves the scan history. The database rechecks current QC and finishing evidence and uses the existing stock-posting transition on release. |
| FS-115, FS-09, and FS-139 | The gate uses the scanned packed gross, including packaging, and the finalized weighbridge net for the dispatch. The gate checks the recorded vehicle when provided and uses the existing independent manual-reading approval. It saves the evidence and tolerance revision used at release. The nightly Data Health report links outstanding weight findings to the loading screen. |
| FS-11, FS-122, and FS-57 | An independently confirmed cast-chemistry rejection with an approved company policy and keyed invoice trace opens a heat NCR. The command holds traced material and creates customer follow-up tasks for shipments. Rework records its input, good output, rejected weight, process loss, and cost. Finished-stock rework posts measured changes and weighed rejects to the existing custody and scrap ledgers. A fresh FS-110 reinspection is required for release. NCR closure requires resolved material holds, completed shipment tasks, and evidence of the corrective action and its effectiveness. |
| FS-63 | Active rack schedules open blind finished-stock counts through the nightly runner. Signed opening and finished-stock ledger discrepancies can advance a scheduled rack. The existing assurance workflow records a supervisor recount and an independent approved ledger adjustment. The programme shows monthly accuracy on first weighed observations. |
| FS-29 and foundry FS-09 | Metal Balance adds a monthly foundry report. It shows generated and received scrap, remelt issues and returns, sales, other ledger movements, and closing yard stock by alloy and category. It compares posted scrap with heat charge sheets and feeds differences to Data Health. Recorded dross is displayed alongside weighed yard receipts. |

## Database And Application

- Four additive migrations follow Batch 10. They cover the [dispatch loading gate](../../supabase/migrations/20261126100000_fs_dispatch_loading_gate.sql), [heat recall](../../supabase/migrations/20261126101000_fs_heat_recall_ncr.sql), [cycle-count programme](../../supabase/migrations/20261126102000_fs_cycle_count_programme.sql), and [scrap reconciliation](../../supabase/migrations/20261126103000_fs_scrap_remelt_reconciliation.sql).
- Approval, load, recall, and schedule records are company-scoped with RLS and guarded RPCs. The physical posting paths continue to use their existing stock ledgers. Blind count lines hide expected weights from counters in both the assurance screen and direct table reads.
- New routes live under Dispatch, Foundry Heat, Inventory, and Production Metal Balance. The existing dispatch form, mobile dispatch queue, Shop Floor Scanner, metal trace, assurance, scrap, and Data Health screens link to them. Camera access is enabled for the loader route.
- The new SQL regression covers trace, hold, rework, recount, and scrap. The physical-bundle regression covers scan, unloading, weight, role, and stock posting. The Chromium regressions cover the loader, manifest approval, and camera policy. The native PostgreSQL runner checks competing scans using independent connections.
- The designated checkout holds the required Batch 8–10 code and migrations as working changes. Branch integration and deployment are pending.

## Local Verification

- `npm run test:replay` applied all 367 SQL files. `npm run test:postgres` also replayed the chain on PostgreSQL 17.12 and passed the role, company isolation, and concurrent mutation checks. Two independent sessions scanned the same bundle, and exactly one scan was accepted.
- The focused SQL tests passed for dispatch posting, delivery and returns, recall hold and release, supervised cycle counts, and the scrap weight bridge. Browser tests exercised manifest approval, the 375 px loader and Shop Floor Scanner, and camera policy.
- `npm test` completed all 400 test files with 3,560 passes and two failures. The failures came from a stock source selector matching two bundle rows and a wording assertion for the old dispatch form. Both corrected checks passed in the final focused run of 59 dispatch, mobile loader, and camera regressions.
- `npm run build`, `npm run typecheck`, and `npm run lint` passed. Lint reported five existing warnings. The reservation and invoicing acceptance script now uses the gate. Its syntax check passed, and an Auth/REST run is pending an acceptance database with the new migrations.

## Factory Acceptance

1. Record the signed dispatch tolerance and verify a representative manifest on a real loader account. Use the physical QR labels, confirm that a held bundle is refused, and compare the scan history with what was put on the vehicle.
2. Pair the vehicle weights and, for a manual reading, have a different responsible manager approve the evidence. Compare the displayed gross, net, difference, and limit with the signed weighbridge ticket. Verify the dispatch stock posting and the link from the next Data Health run.
3. Record Omalco's approved hold-and-release policy and verify one real cast heat through consumed billets, a bundle, a dispatched manifest, and issued invoice goods lines. Exercise hold, follow-up, rework, reinspection, and closure using the authorized staff roles.
4. Schedule a rack and verify the first count, independent recount, and approved adjustment against signed sheets. Use the existing billet reconciliation for historical billet lots.
5. Reconcile the monthly scrap report with weighed yard openings, sale tickets, and charge sheets. Review unclassified alloy and any observed opening awaiting a physical count.

The read-only AlExMS check returned zero cast heats and zero invoices. The build used synthetic trace, policy, and weighing evidence in disposable databases. Factory sign-off requires Omalco's approved policy, approved tolerance, live trace, and operator checks.
