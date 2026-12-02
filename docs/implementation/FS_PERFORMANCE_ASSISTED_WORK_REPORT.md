# Performance and assisted work

26 November 2026. The [FABLE catalogue](../../../../FABLE_SUGEGSTIONS.md) defines FS-44, FS-50, FS-94, FS-95 and FS-134. The implementation runs in the existing `.worktrees/codex-v1` checkout with synthetic data and real local Supabase Auth, PostgreSQL and PostgREST.

## Workstream coverage

| Item | Integrated delivery | Acceptance still open |
| --- | --- | --- |
| FS-44 | The five-year fixture includes 24,001 orders, 24,005 press jobs, 240,000 stock movements and 240,000 audit rows. Indexed lists page before expanding related fields, and Audit Logs uses timestamp-and-ID cursor paging. The Orders overview aggregates all visible orders in PostgreSQL. The local harness exercises 20 list paths, all 16 Report Builder sources, the Orders aggregate and 18 simultaneous requests. | Hosted pilot timing, selection based on actual screen usage, wider cursor paging, scheduled summary tables and monthly partitioning of the canonical ledgers. Audit log references and stock-movement uniqueness need to survive any partition migration. |
| FS-50 | Factory Assistant reads the signed-in company's records. It links late orders and weighted die recovery to their sources, checks four anomaly types, drafts follow-ups, NCR summaries and handovers, and proposes section weight and CCD. Customer PO and supplier bill intake open the existing review flows. | A live image-provider run with approved credentials and samples, forwarding from a mailbox into the app, and factory acceptance. Forwarded email text, TXT and CSV can already be reviewed in the app. |
| FS-94 | Explicit projections replace wide reads on selected dashboard, form, settings and portal paths. The shared form, detail and overview projections were checked against the SQL schema. The lint rule refuses new wildcard selects and the baseline fingerprints the remaining 120 calls in 35 files. | Remove the remaining baseline entries, including legacy workflow, PDF and configurator readers. |
| FS-95 | The Orders overview streams and its revenue chart opens on demand. The QR camera, report PDF and new configurator elevation load after user interaction. Customer, profile and alloy reads use tagged caches. The CI job checks the initial JavaScript for six routes. | Signed-in hosted acceptance. |
| FS-134 | Shared functions define the identity fields for customers, profiles and dies, active staff, dispatchable orders and measured jobs. Costing rates, the configurator, quote and dealer-order records, quality plans, production detail, search and the assistant use them. | Migrate the remaining direct readers where their record scope and required fields match. |

The quotation provider receives structured commercial requirements without raw prompt text, cost, margin or customer identity. Optional NVIDIA image transcription requires company settings, a permitted role, a server-side model configuration and consent for the individual image. It supplies text to the same review paths. Calculated drawing weights use an explicit cross-sectional area or labelled weight. The drawing also needs a labelled CCD. See the [NVIDIA vision request format](https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-nano-12b-v2-vl-infer).

Assistant paths take their company and authority from the current session. Five additive migrations introduce scoped order aggregation, faster list paths, die recovery and recorded die-correction counts, plus a restricted audit table. The payment and expense policies resolve the same claims once per statement. `authenticated` and `anon` cannot read or write the assistant audit. The server can read and append entries for idempotent proposal and review access. Human review and existing commands own business writes.

## Verification and evidence

- Native PostgreSQL 17.12 replayed two baselines and all 370 migrations, then passed the schema, permission, Storage policy and independent-session checks through FS Batch 10. The targeted SQL regression verified that finance reads still return only same-company records for permitted roles.
- All 3,567 regression checks passed when the 402 files were rerun in the separate unit, database and browser layers. The counts were 1,206 unit, 1,797 database and 564 browser checks. The initial combined run hit missing fixture font files and a migration snapshot that changed mid-run. The final Audit Logs projection was checked separately with the production build and signed-in browser run. Lint reported zero errors and five existing warnings, and TypeScript passed.
- Signed-in Chromium covered the five assistant modes, both review handoffs, tenant and role refusal, audit restrictions and cursor paging, streaming, cache reuse and immediate invalidation after a customer save, the scanner and elevation controls, and a valid PDF download. The [browser results](../evidence/FS_PERFORMANCE_ASSISTED_WORK/browser-results.json) enumerate the checks.
- The [load results](../evidence/FS_PERFORMANCE_ASSISTED_WORK/performance-results.json) report twelve timed samples per query after warm-up. The slowest list p95 was 367 ms against a 1 second budget. The slowest report p95 was 306 ms against a 3 second budget. The payment list p95 dropped from 1,421 ms to 16 ms after the policy change. The 18 simultaneous requests finished in 1,085 ms with four active REST connections observed. Queries cover up to 1,000 report rows, and Chromium separately saved a report and exported its PDF.
- The final Webpack production build passed. The six routes measured 338.8 to 383.2 KiB gzip against a 400 KiB limit. Report Builder measured 349.5 KiB gzip. The default Windows Turbopack build stopped when its PostCSS worker exited before the handshake.
- The read-only AlExMS advisor on 26 November reported 710 unindexed foreign keys, 18 row-policy initialisation findings and 18 duplicate-index findings across the existing hosted schema, among other notices. Verify table relevance and actual query plans before applying remediation. [Supabase Performance Advisor](https://supabase.com/dashboard/project/pkawmdxtmsdgigsehcmb/advisors/performance)
- The read-only AlExMS migration check found head `20261126073017`. The assistant audit table, Orders aggregate and die-correction RPC were absent. A separate staging project was unavailable in the connected Supabase accounts.

| Screenshot | What it shows |
| --- | --- |
| [Overdue orders](../evidence/FS_PERFORMANCE_ASSISTED_WORK/01-order-answer-desktop.png) and [recovery](../evidence/FS_PERFORMANCE_ASSISTED_WORK/02-die-recovery-desktop.png) | Real source links with a stated reason or calculation basis. |
| [Anomalies](../evidence/FS_PERFORMANCE_ASSISTED_WORK/03-anomalies-desktop.png) and [draft](../evidence/FS_PERFORMANCE_ASSISTED_WORK/04-follow-up-draft-desktop.png) | Record-level signals and a follow-up awaiting human use. |
| [Customer PO](../evidence/FS_PERFORMANCE_ASSISTED_WORK/05-customer-po-review-desktop.png) and [supplier bill](../evidence/FS_PERFORMANCE_ASSISTED_WORK/06-supplier-bill-review-desktop.png) | Extracted values inside the existing review forms. |
| [Mobile drawing](../evidence/FS_PERFORMANCE_ASSISTED_WORK/07-drawing-assist-phone.png) | A 425 mm² section yields 1.148 kg/m and a labelled 52 mm CCD. |
| [Loading Orders](../evidence/FS_PERFORMANCE_ASSISTED_WORK/08-orders-streaming-desktop.png) and [rendered Orders](../evidence/FS_PERFORMANCE_ASSISTED_WORK/09-orders-overview-desktop.png) | The shell renders while the aggregate is in flight, followed by the opened revenue trend. |
| [PDF export](../evidence/FS_PERFORMANCE_ASSISTED_WORK/10-report-export-desktop.png) | The signed-in report confirms the completed download. |
| [Audit cursor](../evidence/FS_PERFORMANCE_ASSISTED_WORK/11-audit-cursor-desktop.png) | The second page preserves the filter and contains ten different entries. |

## Reproduce locally

1. Use `npm run test:postgres` with a fresh local PostgreSQL 17 `fs_replay` database. For the signed-in run, expose the replayed database only on the loopback acceptance stack configured in `scripts/run-local-performance-assistance.mjs`.
2. Apply `scripts/lib/factory-performance-fixtures.sql`, `scripts/lib/factory-assistance-samples.sql` and `scripts/lib/factory-performance-report-fixtures.sql` in that order to the disposable database. The seed scripts reject a database outside the local fixture contract.
3. Run `node --no-warnings --experimental-strip-types scripts/run-local-performance-assistance.mjs --benchmark-only` and run the same command with `--browser-only`. Read the results and captures in `docs/evidence/FS_PERFORMANCE_ASSISTED_WORK/`.
4. Run `npm run lint`, `npm run typecheck`, `npm run build` and `npm test`. Run `node scripts/check-first-load-budget.mjs` against the production output. On a Windows machine with the PostCSS startup error, `npm run build -- --webpack` provides a verified production build path.

The signed-in workstream is integrated in the development checkout. The checkout is detached and contains earlier uncommitted work. Git release integration, hosted migrations, deployment and factory sign-off are open.
