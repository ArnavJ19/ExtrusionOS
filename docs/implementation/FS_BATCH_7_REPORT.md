# FABLE Batch 7

23 November 2026. The catalogue defines roadmap phases 0 through 5. This run treats Phase 7 as the seventh implementation batch. It uses the development checkout at `.worktrees/codex-v1`, detached at `3bd03b48246eba90ac7ea7d8d4720d2b899aceab`. The separate root checkout was observed at `8a691bf937d3aa1f7b608e4904d39cf849ab5856`.

Ten recommendations were selected. FS-98, FS-113 and FS-129 are implemented locally. Seven remain partial. The batch has zero blocked items and zero verified-existing items.

## Scope and acceptance

| FS | Priority gap and implementation | Status | Remaining acceptance |
| --- | --- | --- | --- |
| FS-08 | Certified receipt and signed cut-over use the physical billet ledger. The owner dashboard sums its stores balances and the purchasing plan uses matching free, quality-cleared pieces. Shared work and packaging already use measured line and stock evidence. | PARTIAL | Actual signed opening acceptance, custody coverage and reconciliation for other material types. Grouped surplus needs exact lot allocation and release. |
| FS-43 | Staff and company scope are derived on the server. The billet archive preserves tenant reads and rejects direct edits. Browser checks cover restricted financial and Foundry links and a bundle key from another dispatch. | PARTIAL | Full table, RPC, portal, hosted identity and actual Storage API coverage. |
| FS-89 | Shared planning, measured output, certified receipt and new billet lab requests use guarded, audited commands. The aggregate release writer is closed and historical corrections retain the existing authorization checks. | PARTIAL | The older operations table writers and direct grant closure need a matching release with the separate foundry receiving work. |
| FS-98 | Replaced browser prompts in production, finishing, transport and scanner discard. The consequence reviews display quantities, preserve the finishing rejection reason and suppress overlapping confirmation clicks. Chromium checks focus, dismissal, measured values, an action failure and duplicate clicks. | IMPLEMENTED | Signed-in operator walkthrough. |
| FS-108 | Database and browser cases cover shared work, permissions, exact measurement, the receipt-to-press path, stock and purchasing balances, and historical correction and reversal guards. A fixture applied the archive migration to an existing row and verified its identity and foreign keys. | PARTIAL | Replace remaining text-only checks and complete signed-in factory acceptance. |
| FS-109 | Certified receipt, signed cut-over, new lab requests, the owner dashboard and purchasing plan use physical billets. Production and dispatch follow their exact ancestors. The original aggregate rows are held in a private table and the existing name resolves to a read-only compatibility view. | PARTIAL | Reconcile verified historical records where present, verify the staged release with operators and retire the compatibility view after its remaining readers move. |
| FS-113 | A keyed plan serves compatible lines on the same order. Measured output feeds order progress, verified packs and invoice lineage. Exact three-decimal whole-run QC and the shared database release check now govern the picker, tag recording and dispatch. The historical report retains unresolved jobs for review. | IMPLEMENTED | Grouped finishing, individual partial QC release and shared surplus need their own exact lot controls. Historical rows without trustworthy evidence need review. |
| FS-117 | The job, heat, purchased lot, invoice and payment links use the shared registry. Bundle links use a persisted packing row and its matching dispatch. The trace command follows the actual released lot and receipt in both directions. | PARTIAL | Registration and existence checks for the remaining producers and recurring stale-link checks. |
| FS-129 | Connected the seven catalogue detail pages. Customer and order show permitted invoices and receipts. Customer also shows dispatches and support tickets. Order and job show QC, finishing and packing handoffs. Dispatch and invoice resolve the exact bundle and links to its source records. Profile shows stock, QC and customer order lines. Die history links run recovery and exceptions to their source records. Existing panels show customer outstanding balances, job stock, dispatch weighbridge evidence and die location. | IMPLEMENTED | Signed-in operator walkthrough on staging. |
| FS-133 | Weighed scrap and bundle weights use the shared three-decimal rule. Dispatch totals sum rounded observations in integer thousandths. Packed invoice amounts use shared decimal multiplication and paise rounding. Tests cover half-unit ties, missing tare input, explicit zero tare and a small valid invoice line that rounds to zero. | PARTIAL | Remaining recovery, finance and reporting formulas and the full lint boundary. |

FS-03 branch protection and FS-06 provider acceptance remain separately tracked. Signed openings and signed-in staging are external dependencies. This batch advances the linked production work under the existing release and material guards.

Catalogue totals across 139 recommendations are 12 implemented, five verified existing, 17 partial, three blocked, one superseded and 101 not started.

## Operator workflow

1. Open a planned job on an order with compatible mill-finish lines. Allocate kilograms and review the revised job total. Check that the plan-level quantities match the allocations and the billet requirement is ready before press release.
2. On completion, record weighed kilograms and counted pieces for each line. Record zero for both on an unfulfilled line. Review the totals and weighed scrap. Compare the saved allocations and order progress against the actual run. If needed, record an audited correction before downstream disposition.
3. Release the entire run through QC and complete packaging with issued material. In the tag station or physical dispatch form, select the producing job and exact order line. Verify that a partial release, wrong line or overpacked quantity is refused. Follow the posted bundle to its producing order line and confirm the invoice draft uses its exact packed quantity and rate.
4. Review the open historical jobs under Production → Unresolved production source lines. Use the approved source records for any later reconciliation.
5. Open the invoice as accounts and follow a goods line to its exact tagged bundle. Open the same dispatch as owner to check the order line, producing run and its billet sources. Review the customer's receipts on page two and open a quality exception from the producing die's history.

Compatible jobs share an order, profile, fixed piece length, die where specified, technical revision and mill finish. A planner may allocate up to 20 lines. The primary line remains an exact foreign key for earlier readers. Unresolved history retains its original references. A grouped run requires one QC approval for all output when QC is enabled, completed packaging with issued materials and no active job hold. The ordinary single-line flow remains available for finishing and surplus.

## Source and database

- `20261123120000_fs_production_line_output.sql` adds measured quantities and stable allocation identities to `production_job_lines`. `set_production_line_plan` and `record_production_line_output` validate line balances, check the reviewed job version and use the existing atomic completion and correction commands. The authenticated role keeps read-only table access. Audits record the actor and old and new quantities.
- `20261123121000_fs_production_line_handoffs.sql` connects order progress and stock commitment to the keyed rows. It verifies exact bundle provenance, limits packed quantities to measured output, uses the canonical sales lineage and checks whole-job release. The prepared tag and resulting manifest share the same allocation. Apply the two files in timestamp order after the Batch 6 attribution dependency.
- `20261123122000_fs_shared_dispatch_release.sql` follows the two attribution files. It expands inspected weight to three decimal places, reinstates the existing QC trigger in the same transaction and retains recorded history. The shared-run release predicate requires an exact approved whole-run weight when QC is enabled and refuses unresolved rejection, rework and active holds. `get_shared_dispatch_release` derives company and role from the session and returns only eligible job IDs and release flags to dispatch staff. The tag and packing writers continue to enforce the same predicate inside their transactions.
- `production-line-plan.ts`, `job-line-plan.tsx` and `production-output-workflow.tsx` connect the plan and output commands to the job. `job-line-evidence.tsx` provides allocation and billet-source views. `consequence-review.tsx` is shared by the production, finishing, delivery and scanner controls. Order progress, dispatch packing history, verified bundle construction and invoice arithmetic use the existing data paths. The native replay runner and recorded-history overlay include the new checks.
- The existing primary and historical keys are preserved. The new UUID identifies an allocation, while packing stores the production job ID and order item ID in the existing composite foreign key. The invoice continues to use its exact packed-line key. No historical weight or specification is inferred.
- `dispatch-packing-panel.tsx`, `invoice-packing-panel.tsx` and `manifest.ts` follow the persisted dispatch and packing keys, with ten results per page. `billet-source-evidence.ts` resolves both cast and purchased sources for permitted readers. The displayed billet sources belong to the producing press run. An individual bundle's share of each billet is unrecorded.
- `production-handoff-panel.tsx`, `related-billing-records.tsx`, `customer-delivery-history.tsx`, `profile-related-records.tsx` and `die-run-history.tsx` use bounded company-scoped reads under existing RLS. The pages stream the panels independently and use scoped pagination or a filtered database link for longer lists. Die-run recovery uses measured billet weights when present and exposes missing input as unavailable.
- `dispatch-measurements.ts`, `dispatches.ts`, `dispatch.ts`, `preparation.ts` and `review.ts` share the rounding boundary from preview through save. The dispatch submission payload retains its existing observation fields. The focused browser tests exercise the actual linked panels with synthetic PostgREST responses.

## Quality and release

| Check | Result |
| --- | --- |
| `npm run lint` | Passed with five existing warnings. |
| `npm run typecheck` | Passed. |
| `npm run build` | Turbopack passed and generated 266 static pages using synthetic loopback Supabase settings. |
| `npm test` on the application snapshot | Completed 394 files. 3,525 of 3,528 checks passed. AP-037 and AP-024/AP-058 reached the 15-second initial browser navigation timeout at 375 px. The packed invoice parity assertion matched the previous source text. |
| Reruns of the full-suite failures | All four AP-037 and AP-024/AP-058 cases at the two viewport widths passed. The corrected packed invoice parity file and invoice-item suite passed 11 checks. The corrected test file also passed lint. |
| Baseline production, dispatch and scrap checks | 39 passed before the change. |
| Focused application and browser | 42 dispatch and production checks passed, including the shared allocation preview and keyboard review at 375 and 1,280 px. The finishing browser suite passed all four scenarios. |
| Invoice and receipt arithmetic | 52 passed, including the half-paise case, posted invoice/return payment cases and receipt arithmetic. All 11 tests in the packed-line parity and invoice-item files passed after replacing the old source-text assertion with a measured quantity, rate and amount check. |
| Standalone PGlite and recorded combined history | 341 replay files passed. The combined history replayed 354 migrations and the four shared-job assertions passed through the invoice draft. The combined history represents the recorded Phase 4 order plus the listed development stages. |
| Native PostgreSQL 17.12 | Two baselines and 339 migrations passed. The role matrix refused 2,295 direct mutations and checked per-role RPC and row visibility. The Storage matrix ran 306 policy assertions. The two-session checks posted one shared completion, one completion audit and one exact-line dispatch. |
| Focused Storage matrix | All 306 assertions passed on each of PGlite and PostgreSQL after updating the fixture adapter to execute under the intended application role. |
| Dependency audit | No production vulnerabilities were reported. The full audit passed at high severity with seven moderate development advisories. |
| Signed-in staging | Unavailable. The runner reports that dedicated staging is disabled. |

At launch, all 2,119 source and configuration file fingerprints matched. The closeout comparison checked 2,101 application, SQL, test and configuration files and found only the invoice test correction. The earlier full run passed 3,522 of 3,526 checks. Its three NOV mobile fixture timeouts passed in focused reruns. The fourth failure was the Storage test adapter, which passed after correction in the final full run.

The first native fixture omitted its synthetic GST source and was refused by the existing dispatch guard. Adding the fixture rate allowed both independent-session checks to finish on a fresh replay. The disposable cluster shut down. Physical operator, signed-in Auth and Storage API acceptance await the dedicated environment. The development work remains uncommitted at the detached baseline. `main` is 25 commits ahead of that baseline, so publishing requires reconciling the local work with those commits. This run has no hosted migration or deployment receipt.

### Follow-through verification

| Check | Result |
| --- | --- |
| `npm run lint` | Passed with the same five existing warnings. |
| `npm run typecheck -- --incremental false` | Passed. |
| `npm run build` | The final Turbopack build passed and generated all 266 static pages. It used synthetic loopback Supabase settings. The separate source copy could not resolve its parent dependencies for the build. |
| `npm test` | Passed all 3,534 tests across 395 files. Zero failures, cancellations or skips. The runner exited 0. |
| Focused production, dispatch, invoice and linked-record regressions | All 69 checks passed. They include five Chromium checks, the exact 95.001 kg QC disposition, opening-stock refusal and rollback, a real packaging issue, tagged dispatch and the invoice amount. |
| Existing dispatch browser suite | All 33 checks passed after restoring the existing submission payload shape. |
| `npm run test:replay` | PGlite replay passed all 342 baseline and migration files. |
| Recorded combined-history regression | The 355 migrations replayed and all four shared-run checks passed. |
| `npm run test:postgres` | PostgreSQL 17.12 replayed two baselines and 340 migrations. The role matrix refused 2,295 direct mutations and executed 306 Storage policy checks. Independent sessions committed one shared completion, one prepared tag and one 37.001 kg dispatch. The disposable database shut down after verification. |
| `npm run test:e2e:staging` | Unavailable because dedicated signed-in staging is disabled. |
| Hosted schema metadata | A read-only AlExMS query returned PostgreSQL 17.6, a two-decimal QC weight field, neither shared-run RPC and no Batch 7 migrations in the ledger. |

The test copy matched the worktree across 2,073 application, test, migration and configuration files. An intermediate full run reached six NOV-018/095 browser navigation timeouts and was stopped. The isolated copy lacked the font assets that the fixture opens by a relative path. The first affected case passed in isolation after the installed fonts were restored, and all six passed in the final full suite.

Release requires the Batch 7 migration files in order, including the laboratory migration below, and application deployment from a reconciled checkout. `main` has independent changes in all seven linked detail pages and in `dispatch-form-client.tsx` since the detached baseline. Confirm full-run QC, packaging issue, the physical bundle tag and invoice trace with actual operators. Individual line release, grouped surplus and billet-to-bundle apportionment remain outside the recorded evidence.

### Physical billet laboratory stage, 24 November 2026

The fourth Batch 7 migration, `20261123123000_fs_physical_billet_laboratory.sql`, extends the existing reviewed specialist command. A new request can use the canonical cast heat or purchased lot directly. The existing composite company keys support both choices, and retests retain the sample identity, physical lot and test methods. Legacy requests remain readable. An incoming release with an existing reconciled key opens the physical lot from the receipt record.

Use **Request laboratory testing** on the cast or purchased lot. Review the labelled sample, the test methods and the lot before confirming. Confirmation holds the lot for future stock operations. Record custody and every test result, then let an authorized Quality reviewer release the sample. A separate unresolved sample still holds the lot. Cancelling a request that has results retains the hold, and a replacement for the same sample must retain the recorded tests and method revisions.

The stock writers and the linked press push use `private.fs_assert_billet_lot_quality`. It preserves the mapped legacy incoming and laboratory checks and the receipt certificate reversal guard. A per-lot lock prevents a competing stock operation from proceeding while confirmation changes that lot's status. Manual allocation shows the laboratory hold on the read path, and priority allocation skips lots with open physical laboratory holds.

The database regression proves that a hold leaves stores weight intact, a successful issue posts a single 65.670 kg debit, and a hold after issue refuses a linked press push. After clearing the untested request, the tap records the same 65.670 kg and a retry replays the event. The browser workflow used the actual specialist form and command against the disposable database at 375 and 1,280 px. The two layouts loaded the exact selected lot, confirmed the request and showed the source link from the resulting record.

The original selected IDs and catalogue counts still apply. FS-08, FS-43, FS-108 and FS-109 gained coverage in this stage. Reconcile real supplier, heat, opening and receipt records before retiring the historical model. A read-only AlExMS catalog check returned PostgreSQL 17.6 and showed the laboratory migration and RPC are awaiting release. Dedicated signed-in staging is disabled.

The 24 November hosted check found zero legacy billet lots, identity mappings, incoming releases and billet-linked laboratory requests. The hosted `lab_requests` and `incoming_stock_releases` tables still lack their canonical lot keys. Reconcile the missing earlier migration dependencies, including `20261117112000`, before applying the Batch 7 laboratory stage. Active code paths still create legacy records and need conversion before the aggregate can be retired.

| Check | Laboratory stage result |
| --- | --- |
| Focused database workflows | 16 passed, including the press station, supplier certificate reversal and measured billet issue. The updated PGlite role and integration file passed 13 checks. |
| Chromium | The specialist workflow passed at 375 and 1,280 px. Both submissions wrote the selected physical key and opened its record. |
| `npm test` on the laboratory snapshot | 3,535 of 3,536 passed across 396 files, with zero skips or cancellations. The only failure was the legacy missing-material message. The corrected SQL passed the standalone and combined-history reruns and all seven tests in the specialist browser file. Comparison of 2,081 inputs found only the legacy validation message and native verifier assertion changed after the snapshot. |
| `npm run test:replay` and recorded combined history | Standalone PGlite applied 343 files. The same billet and press workflow passed against the combined 356-migration history. |
| Legacy laboratory compatibility | The first full run detected a changed missing-material message. The original wording was restored for the legacy path. Twelve standalone and eleven combined-history tests passed against the corrected SQL, including the older laboratory case and the physical billet path. |
| `npm run test:postgres` | The final migration passed on PostgreSQL 17.12 with two baselines and 341 migrations. It ran 2,397 direct mutation refusals, 170 read RPC role checks, and 306 Storage policy assertions. The final independent sessions refused allocation during and after the confirmed hold, then allocated once and returned the stored requirement ID after cancellation of the untested sample. The disposable cluster shut down. |
| `npm run lint` and `npm run typecheck -- --incremental false` | Both passed. Lint reported five existing warnings. |
| Production build | `npm run build -- --webpack` passed and generated all 266 static pages. Default Turbopack failed twice when its CSS worker exited before connecting. |
| `npm run test:e2e:staging` | Unavailable because dedicated signed-in staging is disabled. |

### Measured purchased billet receipts, 24 November 2026

`20261123124000_fs_purchased_billet_receipt.sql` extends `assurance_command` with a reviewed Stores release. Quality records acceptance and its mill test certificate on the purchase receipt line. Stores selects that decision, records the receipt lot label and supplier heat, and enters the billet dimensions and each measured weight. The command derives the supplier and date from purchasing. It checks both the receipt balance and the selected decision's remaining quantity. When the configured threshold applies, it requires the weighbridge reference.

Confirmation creates the Foundry lot, its numbered physical billets, the receipt release and its audit in one transaction. The existing Foundry number allocator supplies the lot number and the submitted label remains on the receipt and lot. The physical stock trigger posts the measured weights. Purchasing continues to own its financial records. Stores confirmation leaves the billets available for the existing planning commands.

The receipt shows the lot, supplier heat and certificate. Authorized readers can follow the lot back to the receipt. The trace reader resolves both directions from the same stored keys. The database retains the reviewed identity and original measurements, refuses a certificate reversal while released stock depends on it, and checks certificate validity again at stock use.

For operator acceptance, open an accepted purchase receipt under Assurance, choose its certificate, weigh and label the billets, and compare the review total with the actual receipt. Confirm once, open the Foundry lot and verify its stock entries. Request laboratory testing for that exact lot, then confirm allocation and press behaviour when Quality releases it.

| Check | Receipt stage result |
| --- | --- |
| Baseline receipt, identity and action checks | 29 passed before the change. |
| Focused application and SQL | 32 passed. The two exact receipt weights, 34.002 and 46.001 kg, posted 80.003 kg across the physical ledger with no extra aggregate or expense. The tests also cover stored source identity, roles, stale review, repeated confirmation and the receipt-to-laboratory-to-press path. |
| Chromium at 375 and 1,280 px | Both passed through the actual form and server action against disposable SQL. Each refused a fourth decimal, then saved the two measured weights under the selected certificate. |
| Standalone replay and recorded combined history | Standalone PGlite applied 344 files. All 14 receipt, laboratory and legacy checks passed over the 357-migration combined history. |
| `npm run test:postgres` | PostgreSQL 17.12 applied two baselines and 342 migrations. The matrix recorded 2,448 direct mutation refusals, 170 read RPC role checks and 306 Storage policy assertions. Two overlapping Stores sessions posted one 65.670 kg certified receipt. Independent laboratory and stock sessions then verified the hold against that actual lot. The disposable cluster shut down. |
| Lint and typecheck | Both passed. Lint reported five existing warnings. |
| `npm run build` | The default Turbopack build passed with synthetic loopback Supabase settings. TypeScript completed and all 266 static pages were generated. |
| First `npm test` receipt snapshot | 3,537 of 3,540 passed across 397 files. Two FS Batch 2 cases hit the PGlite stack limit after the expanded role matrix and the runner also counted their parent as failed. Payment, invoice and role assertions passed after the role matrix moved to an independent fixture. |
| Final `npm test` receipt snapshot | All 3,540 passed across 397 files. No skips or cancellations. At launch 2,140 application, test, migration and configuration inputs matched the receipt-stage checkout. |
| Signed-in staging | The runner returned disabled. |

This receipt stage retained the historical API. The following stock-reader cut-over closes new aggregate releases and preserves recorded outcomes. Legacy supplier, heat and custody evidence still needs reconciliation wherever such records exist.

The first workflow tests exposed the inherited attempt to allocate each new physical billet during insertion and the generated Foundry number replacing the entered label. The receipt now leaves allocation to Production and stores the receipt label alongside the generated number. Both paths passed the focused and independent-session reruns.

The payment case reached the stack limit during invoice activity logging after reversal. The invoice case reached it during order numbering at setup. Payment recording, reversal and retry passed in a clean fixture. The separated batch verifies all the same role and business assertions with the stack settings unchanged.

### Signed physical billet counts, 24 November 2026

`20261123125000_fs_counted_billet_cutover.sql` changes the billet cut-over section to match one measured weight per exact physical billet code. It verifies the signed count and total, locks the identified billet rows at sign-off and checks both the current ledger and the ledger through the cut-over date. Unknown codes, duplicate lines, missing signed weight and stale measurements are refused. The generated company-scoped FK protects the physical key. Stores can see the signed count and date on the billet reconciliation page.

Sign-off records count evidence in the existing cut-over flow. It leaves stores and the stock ledger unchanged. Reversal retains the original signed rows and physical IDs in the existing archive. Prior signed aggregate sheets retain their original references. Reversing an unused historical aggregate marks it cancelled and preserves its recorded total.

For operator acceptance, download the revised billet-stock template from Data → Cut-over, enter the existing billet codes and measured weights from the signed sheet, load the file and have the authorized second person sign off. Compare the recorded weight and date under Inventory → Reconciliation → Billets. For historical aggregate sheets, confirm the source count and exact lot identities before migration.

| Check | Counted opening result |
| --- | --- |
| Focused application and SQL | 26 passed, including the receipt, specialist, cut-over and existing physical-ledger cases. The cutoff reader shows the signed weight and clears the active count after reversal. |
| Chromium at 375 and 1,280 px | Both passed. Stores uploaded the revised sheet and a second person signed the real record without recording a second stock movement. |
| Standalone and combined history | Standalone PGlite applied all 345 files. AP-007 passed after replay of the 358-migration combined history. |
| `npm run test:postgres` | PostgreSQL 17.12 applied two baselines and 343 migrations. The verifier used the same 65.670 kg piece for the concurrent receipt case, signed count, reversal and laboratory hold. The receipt remained its only stock movement before allocation. The disposable cluster shut down. |
| Independent cut-over retry on PostgreSQL | A second session held the physical row. Sign-off returned a retry message and preserved the loaded document. The retry signed one count, exposed its exact weight to Stores and preserved the sole 65.670 kg stock movement. |
| Lint, TypeScript and production build | Passed. Lint reported five existing warnings and default Turbopack generated all 266 static pages. |
| Final `npm test` | All 3,540 tests across 397 files passed. No skips or cancellations. The isolated copy matched 2,142 application, migration, test and configuration inputs, including the restored build-managed TypeScript references. |

The counted sheet verifies pieces already recorded in Foundry. Register a missing lot with verified receiving or casting evidence before counting it. The ledger still reports ownership as unverified where there is no custody evidence.

The final development checkout remains detached at `3bd03b4` with local work uncommitted. Local `main` is 25 commits ahead of that baseline. The separate root checkout was last observed on `feat/olo-phase4-5` at `f4dfbf3`. Signed-in staging, use of actual factory count sheets and hosted migration acceptance remain pending.

### Physical Stock And Historical Billets, 24 November 2026

`20261123130000_fs_physical_billet_stock_readers.sql` moves the owner stock snapshot and purchasing plan onto the existing physical billet ledger. The dashboard shows exact recorded kilograms, billet and lot counts, and a reconciliation link when there are unmapped historical lots. Cast and allocated pieces stay in the stores total. Purchasing counts free pieces with a compatible alloy, diameter and temper and current quality evidence. The plan records the eligible lots, stock weight applied to demand and safety stock, and missing historical evidence. A lab hold changes purchasing coverage while its weight stays in stores.

New receipts use **Release measured billets**. New billet samples use **Cast billet heat** or **Purchased billet lot**. The old route can still return a confirmed receipt outcome. A previously prepared aggregate release is refused with instructions to reopen the receipt in the measured workflow. Historical lab records retain their custody, results, review and retest.

`20261123131000_fs_billet_batch_history.sql` moves the existing table into the private schema and provides a tenant-scoped, read-only view at its original public name. The original rows, three foreign keys, audit triggers and historical identifiers are retained. The reviewed lot reconciliation commands can still lock and correct verified evidence. Cut-over can reverse an unused historical opening and refuses reversal when a lab request or another dependent record refers to it.

For operator acceptance, post a certified measured receipt in Assurance and compare its pieces and weight with the owner dashboard. Generate a purchasing plan, allocate a billet and place the lot on laboratory hold. Check the resulting free-stock weight and recorded proposal. Open any historical receipt and review its source identifiers under Inventory → Billet Reconciliation. Record verified identity and signed count evidence for any unmapped rows before retiring their compatibility readers.

| Check | Result |
| --- | --- |
| Stock-reader SQL and browser | 69 focused checks passed before the archive move. Chromium passed the stock and purchasing views and the lot-based laboratory form at 375 and 1,280 px. |
| Archive upgrade | An existing 65.670 kg lot retained its values, storage object ID and all three foreign keys after the migration. |
| Standalone and combined history | Standalone PGlite applied all 347 files. All 52 focused archive checks passed. All 12 targeted cases passed on the combined 360-migration history. |
| Native PostgreSQL 17.12 | Two baselines and 345 migrations passed. The verifier recorded 2,448 direct-write refusals, 170 read RPC role checks and 306 Storage policy assertions. Independent sessions verified the receipt, laboratory hold and allocation while the stores and purchasing readers kept their respective quantities. The disposable cluster shut down. |
| Lint, typecheck and build | Passed. Lint reported five existing warnings. The default Turbopack build generated all 266 static pages after the local build worker was allowed to start. |
| `npm test` | Both the stock-reader and final archive snapshots passed 3,545 tests across 397 files. The final run had zero failures, skips and cancellations. The final archive snapshot matched 2,245 inputs at capture. A subsequent check matched all 2,118 application, migration, test and configuration inputs. |
| Hosted catalog and staging | Read-only AlExMS PostgreSQL 17.6 showed `billet_batches` still as a table, zero legacy lots, receipt links or lab links, and neither migration applied. Dedicated signed-in staging is disabled. |

An unfiltered combined-history run passed 49 of 53 cases. The four failures reproduced before both migrations. AP-001 expected 10 nightly jobs and the combined history ran 28. AP-059 expected an actor the combined month-close rules refuse. The catalogue check expected 20 callable Autopilot commands, and the TypeScript registry check stopped in the combined overlay loader. The 12 cases that exercise the affected billet workflows passed after replay.

## Next candidates

| FS | Dependency and next work |
| --- | --- |
| FS-109 | Reconcile verified historical openings and receipts where present. Verify the release with operators and migrate remaining compatibility readers before retiring the view. |
| FS-111 | Key QC dispositions to the physical stock batches and job lineage before permitting individual partial releases from a shared run. |
| FS-08 | Extend the ledger to finished-profile stock using existing dispatch consumptions, cutting runs and transfer history. Verify that reservations only change availability and that transformations account for each lot once. Reconcile signed opening balances when factory counts are available. |
| FS-89 | Move the remaining legacy writers through audited commands and close their table grants with the matching foundry release. |
| FS-43 | Expand role, command and Storage coverage in the intended signed-in environment. |
| FS-108 | Extend independent-session fixtures through the remaining finished-stock transfer and custody paths. Replace inherited source assertions with behaviour checks and complete signed-in factory acceptance. |
| FS-110 | Read final and in-process inspection evidence through a common release query after the physical lot keys are in place. |
| FS-117 | Register the remaining document and event producers with their access rules and recurring link checks. |
| FS-139 | Report unresolved production, packing and invoice keys and calculate dispatch trace coverage from the links now available. |
| FS-133 | Make remaining costing and printed figures reproduce the stored transactions at the documented rounding boundaries. |
