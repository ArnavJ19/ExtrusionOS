# Core pilot verification results

## Candidate and limits

The latest frozen candidate with complete app checks is consolidated-v5, manifest SHA-256 `c606895fa5a093041797f14bfb10328ec886cc1b16621e0d54ef7e27622adf6b`, with 4,996 source files and 551 migrations. Candidate is preparing v6 with an additional 552 migration; its final manifest is pending. The isolated `core-pilot-localverify-v5` copy has package-local dependencies and is used only for verification overlays. The current scenario overlay SHA-256 is `fea71e3446f806fe28df7010b4e8f9a16699d7e2d11cd8ac2338970d801589cc`; the finance browser overlay SHA-256 is `546b0b8df4fb2ce8dc180aa6538e37230ef76d51a879984f87827b989395d987`. Sensitive environment variable names were cleared for executed checks.

The isolated v3 and v4 candidate results below are separate from the mixed root checkout, which contains excluded advanced fenestration changes and conflicting migrations. Nothing here establishes hosted staging, Omalco data acceptance, physical commissioning, factory pilot readiness or production system-of-record approval.

## Executed checks

| Check | Result | Evidence and limits |
| --- | --- | --- |
| Candidate manifest verification | Pass, candidate-reported | v5 frozen package: 4,996 source paths / 551 migrations; candidate verified the checksum manifest. The separate localverify-v5 package has copied package-local dependencies and exact test overlay hash matches. |
| Lint | Pass on v5 | Candidate-reported `npm run lint` exited 0. |
| Typecheck | Pass on v5 | Candidate-reported `npm run typecheck` exited 0. |
| Unit suite | Pass on v5 | Candidate-reported 1,544/1,544 passed. |
| Focused v5 replay/tests | Pass, candidate-reported | Full 551-migration PGlite replay and 66/66 focused tests passed. Candidate also reports the 552 operation SQL overlay passed 4/4; v6 consolidated package checks remain pending. |
| AP-085 close blocker | Pass, isolated root overlays | Browser assertions passed at 375px and 1280px; SQL check passed 1/1. Logs: [`core-pilot-ap085-root-overlay-browser.log`](../../.codex/visualizations/2026/12/20/01a29406-c291-74a3-8fc6-c161b5465d0c/core-pilot-ap085-root-overlay-browser.log) and [`core-pilot-ap085-root-overlay-sql.log`](../../.codex/visualizations/2026/12/20/01a29406-c291-74a3-8fc6-c161b5465d0c/core-pilot-ap085-root-overlay-sql.log). The cause was a fixture date derived from a moving IST day; it was pinned to October 20, 2026. |
| Native PostgreSQL 17 | Partial, pending | Database lane reported isolated v3 migration replay, initial schema/security contracts, and the first native security batch passing. Batch 1 covered 17 identities, 15 staff roles and 204 refusals. The full native suite and Phase 19 verifier result remain outstanding. |
| Broad PGlite suite | Pending | Database agent's separate v2 suite was active through TAP #901 at last report. Candidate v3 focused replay passed as above. |
| Production build | Pass on v2; pending on v5/v6 | Default Next 16.5 Turbopack build passed in the disposable v2 package-local copy: 471 static pages generated; exit 0. A current v5/v6 build has not run. |
| First-load budget | Pass on v2; pending on v5/v6 | All six default routes were under 400 KiB gzip: 343.4–371.3 KiB. Current candidate budget has not run. |
| Browser scenario 13 | Focused pass on earlier overlay | The lost-ack run passed with same-ID retry and one effect/receipt; screenshots: [`scenario-13-lost-ack-queued-phone.png`](../../.codex/visualizations/2026/12/20/01a29406-c291-74a3-8fc6-c161b5465d0c/core-pilot-localverify-v5/docs/core-pilot/evidence/scenario-13-lost-ack-queued-phone.png) and [`scenario-13-recovered-phone.png`](../../.codex/visualizations/2026/12/20/01a29406-c291-74a3-8fc6-c161b5465d0c/core-pilot-localverify-v5/docs/core-pilot/evidence/scenario-13-recovered-phone.png). The current scenario overlay changes only scenario 15 fixture setup; scenario 13 still needs a rerun on the final overlay. |
| Browser scenario 15 | Not passed | Its fixture now uses the production invoice RPC and valid order-item → production-job → dispatch → packing lineage, with packed metres within the synthetic order quantity. The latest isolated run timed out after 180 seconds while the broad v5 PGlite suite was active; no scenario 15 screenshot was written. No application failure was established. It must be rerun after resource contention clears. |
| Finance Tally close link | Pending | Root overlay asserts the checklist data contains the expected trial-balance blocker and that the rendered link points to `/invoices/tally?period_end=2026-10-31#tally-reconciliation`. This browser test requires the fixture database; it has not completed yet. |
| Browser scenario 14 | Pass, synthetic UI only | One Chromium run passed active and revoked local RPC projections at desktop and phone sizes, no-overflow checks, malformed-token no-RPC behavior, and axe WCAG 2.1 A/AA checks. Exact diagnostic screenshots and the durable log are linked below. They are unstyled fixture-rendered images, not production CSS visual evidence. |
| `npm run test:browser` | Pending on v5/v6 | Prior v3 full run ended 740/745 with five failures, including AP-085 fixture date drift, scenario 13 route interception before offline mode, scenario 15 direct-table insert rejected by RLS, and the Tally link assertion. AP-085 is fixed in the root overlays above; scenarios 13/15 and the Tally link still require full-latest confirmation. |
| Hosted authentication, staging and real integration | Not run | Hosted endpoints, hosted secrets, external providers and real company records were excluded. |

The initial v3 build attempt through an external `node_modules` junction failed during Turbopack dependency resolution. A default build then passed on the v2 package-local dependency copy without changing Next configuration. A v5/v6 default build and budget are still required.

## Requested factory scenarios

The original directive requires actual database balances, status, audit history, permissions and rendered outputs for each scenario, including partial work, duplicates, concurrent actors, stale approvals and rejection paths. Existing test names below identify useful coverage in the source; unless the status says otherwise, they are repository coverage and not a current pass on this candidate. Several scenarios remain separate subsystem tests rather than one joined factory journey.

| # | Scenario | Existing source coverage | Current gap or status |
| --- | --- | --- | --- |
| 1 | Customer enquiry, quotation, approval, order and planning | Quote status, quote physical-demand SQL, OLO and Phase 19 tests; the historical 50-scenario register says no single full quote-to-cash test. | New connected core-pilot quote-to-cash SQL journey is under candidate review; no completed execution result is recorded here. |
| 2 | Supplier PO, weighment, receipt, QC and accepted billet stock | Purchase lifecycle, purchased billet receipt, billet laboratory and quality release SQL tests. | No one joined acceptance proof for the entire procurement-to-billet path has been established here. |
| 3 | Metal charge, heat, chemistry, billet, press and finished bundle | Foundry/press suites and Phase 6 foundry SQL. | Connected genealogy and all measured mass-balance outputs still need one isolated acceptance journey. |
| 4 | Press downtime, shift handover, revised schedule and resumed job | Shift handover and factory planning suites; Phase 9 downtime tests. | No executed journey currently ties the outage, handover, schedule revision and resumed output together. |
| 5 | Finishing subcontract, partial return, rejection, rework and accepted stock | Finishing partial retry, receipts browser and workload tests. | External custody, rejected material and accepted stock are not shown together in a current executed proof. |
| 6 | Quality hold, NCR, concession/reinspection and controlled release | Phase 8 quality, quality release SQL and AP-053 tests. | The full hold-to-release journey and downstream dispatch refusal need candidate-bound execution evidence. |
| 7 | Reservation, packing, weighbridge, gate, dispatch and delivery | Dispatch reservation, Autopilot batch 4 browser, gate, loading and delivery tests. | Existing browser coverage is fragmented; one linked order-to-delivery balance and audit trail is not recorded as a current run. |
| 8 | Invoice, receipt, bank reconciliation, credit note and refund | Financial workflow review, AP-024 replay and credit-note idempotency tests. | A single connected invoice-to-refund reconciliation journey remains unverified. |
| 9 | Supplier invoice, approval, payment and Tally reconciliation | Purchase lifecycle, TDS invoice and Autopilot batch 4 Tally export tests. | One supplier-bill-to-payment-to-Tally balance proof remains open. |
| 10 | Backward and forward recall of a held lot | FS recall/count/scrap, FS quality trace, Phase 8 quality tests. | Full invoice/customer-to-source-lot and forward affected-customer trace needs acceptance evidence. |
| 11 | Inventory count, discrepancy, recount and approved adjustment | FS recall/count/scrap SQL tests explicitly cover blind count, recount and approval. | Candidate-bound result and ledger before/after balances remain pending. |
| 12 | Equipment fault, maintenance work order, spare issue and approved return | FS maintenance consolidation and AP-054 preventive-maintenance coverage. | The whole fault-to-return journey, including spare ledger movement, remains unverified as one flow. |
| 13 | WAN outage, supported offline work, recovery and idempotent replay | Existing offline transport browser and AP-094 floor browser coverage; AP-006 offline SQL checks replay identity and conflicts. | Focused v5 test passed with lost acknowledgement after commit, same request ID on retry, and one effect/receipt. Rerun is still needed on the final scenario overlay. |
| 14 | Customer/dealer access, permitted document and revoked access | AP-060 SQL tests safe projection, token revocation and expiry; batch 4 browser test creates a customer status link. | A prior isolated component fixture run passed active/revoked desktop/phone rendering, prohibited-field checks, malformed-token no-RPC behavior and axe WCAG 2.1 A/AA. RPC was mocked; authenticated real-tenant grant/revoke remains open. Full browser-layer rerun is in progress. |
| 15 | Month-end close, locked period and permitted correction | AP-059 SQL and browser tests cover close, independent approval and locked posting. | New synthetic-browser journey includes refusal, independent approval, the production `save_invoice_atomic` path, posting audit row and re-close. Latest attempt timed out under broad-suite resource pressure; no pass is claimed. |

## Browser and visual evidence boundary

The new scenario suite uses Chromium against actual React screens. Scenarios 13 and 15 route the real application actions to isolated synthetic PostgreSQL fixture state; they do not use a hosted database or real factory data. Scenario 14 renders the actual public status page component with a mocked local RPC result, because this fixture does not provide production Supabase authentication. It proves display behavior, not a signed-in real-tenant grant/revoke journey.

When the suite runs, evidence is directed through CORE_PILOT_EVIDENCE_DIR to an artifact folder, not the repository's existing evidence directories. Required captures include phone and desktop workflow states. No new screenshots are claimed until the test process returns an exit code and the files are inspected.
