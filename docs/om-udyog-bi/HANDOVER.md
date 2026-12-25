# Handover: reporting, documents and analytics for dealers (Om Udyog)

State on 2026-12-25, 03:30 IST. The open points of the earlier handover are closed. Results, checks and the state of the live system are in [COMPLETION_REPORT.md](COMPLETION_REPORT.md); this file keeps what the next person needs to work on it.

## 1. In short

- All 340 requirements are built. 330 are verified, 9 wait for the dealer's accountant, 1 needs a government login. See [REQUIREMENTS_TRACKER.md](REQUIREMENTS_TRACKER.md).
- The speed fault is fixed: 2.8 s for the slowest report on 8,610 documents.
- All 25 database files are live. The app is committed on `release/om-udyog`, merged with `main`, and **not pushed or deployed**.

## 2. Limits that apply

- No commit, push or deployment without the owner's word.
- Files `20261224300000` to `20261224680000` are live: never edit them. `20261224690000` (money in stored papers) is not applied yet.
- The repository is public: no real stock figures, customers, phone numbers or keys in code, tests or documents.

## 3. Status lists

`scripts/dealer-bi-tracker.mjs` writes the tracker, [TRACEABILITY.md](TRACEABILITY.md), [CATALOGUE.md](CATALOGUE.md) and [METRICS.md](METRICS.md) from the code and `evidence/`. Do not edit those by hand. The "Before" column of the traceability matrix was set by comparing titles, not by a detailed review.

## 4. What to do next

1. With the owner's word: push `release/om-udyog`, merge it into `main`, deploy. See section 8 of the completion report.
2. Take the exercise with real people and devices in [VERIFICATION.md](../dealer-ims/VERIFICATION.md).
3. The accountant checks the GST papers and reports.
4. Print the picture albums again if they are wanted: five papers have a new layout since the last set.

## 5. What is built

**Database**, the four files of the reporting work (the full list is in the completion report):

| File | Content |
|---|---|
| `20261224500000_trade_books.sql` | Accounts, vouchers, closed months, bank and GST statements, targets, demand not met, complaints, landed cost, metal price, planning, statutory records, saved reports, schedules, limits; document numbers |
| `20261224510000_trade_facts.sql` | The shared figures: 35 data sets (37 with `680000`), each field with its formula and right, and one safe query function |
| `20261224520000_trade_papers.sql` | 124 forms, numbering, approval, revision, cancelling, sealed copies, papers that make themselves |
| `20261224530000_trade_intelligence.sql` | Analyses, alert rules, report schedules, reports at day and month closing |

Clients cannot reach any table. Everything goes through `public.trade_command` and `public.trade_read`, which check the dealer, site and role. Cost and profit need their own right.

**Code:** `lib/trade/bi/` (register, periods, statements, forecast, models, dashboards, files, Hindi), `components/modules/trade/bi/`, pages under `/ims` (`analytics`, `reports`, `papers`, `books`, `records`, `planning`, `care`), APIs `/api/ims/analysis`, `/api/ims/papers/[id]`, `/api/ims/records`.

**Tests and tools:** `tests/trade-bi-*`, `trade-books-sql`, `trade-papers-*`, `trade-records-labels-sql`, `trade-scenarios-sql`; in `scripts/`: `lib/trade-year.mjs` and `lib/trade-year-events.mjs` (invented year), `lib/trade-raw-figures.mjs` (second calculation), `lib/trade-papers-world.mjs`, `dealer-bi-preview.mjs`, `verify-dealer-bi-browser.mjs`, `dealer-bi-tracker.mjs`, `measure-dealer-bi.mjs`.

## 6. Faults found and fixed since the last handover

- Money: supplier debit notes counted as customer dues in working capital; customer sales ignored returns; a cancelled bill still counted as sold in several analyses; stock value counted stock without a cost.
- GST: challan and transfer numbers were longer than the 16 characters allowed; the GST register was wrong in period and rounding; the challan lacked HSN and the buyer's address and GSTIN; the credit note lacked the invoice date.
- History: changes to document lines and racks were missing; identical changes were merged; missing invoice numbers were reported falsely.
- Pages: Documents and Statutory records crashed in the production build; some drill-downs were empty or missing; eleven reports were too wide.
- Hindi: debtors and creditors were swapped.

## 7. Known limits

- Piece codes are given only to sections, one bundle at a time. The copy on a device without a connection does not know them (7, 215).
- A goods return is credited at the rate of the bill; the amount of a debit note is not part of it (186). Cancel the debit note first if it should go too.
- Omalco's own cost and profit are shown to Omalco's owner and admins only, never to a dealer (322). A job whose cost is incomplete is counted, not guessed.
- E-way bills and e-invoices are only recorded; there is no government connection (260, 292, 293).
- Bank and GSTR-2B come from imported CSV files.
- Payments to suppliers settle the oldest bill first. The GST inside expenses is not split.
- Stock turnover uses the average weight at today's cost.
- Day closing shows sold weight before cancellations. The older dead and slow stock pages count a cancelled sale as the last movement.
- Changes to the legal entity are not in a dealer's change history.
- Scheduled mails hold a link, not the file. Reports are not sent by WhatsApp.
- Forecasts need sales history; products with too little are left out.
- Never tried live: email, file storage, label printers, phone camera. The Hindi needs a reader.

**Outside this work, not fixed:** some other ERP pages use browser-only helpers on the server, the same defect that crashed two pages here. Checked again on 2026-12-25: `dies/[id]/passport`, `maintenance/work-orders/[id]`, `tasks/execution/new` and `tasks/commercial/new` are affected and are on `main` already; `components/modules/home-work/home-work-action.tsx` should be looked at too. The pages under `documents/(centre)` and `maintenance/reliability` only pass style names, which works.

## 8. Practical notes

- The tests need a prepared database: `buildMigrationTestTemplate(file)` in `scripts/lib/migration-chain-replay.mjs`, passed as `EXTRUSIONOS_TEST_MIGRATION_TEMPLATE`. Rebuild it after any migration change, also one by the other session, or tests stop with "Migration source changed".
- Run a test: `node --experimental-strip-types --test tests/trade-bi-unit.test.mjs`. The complete acceptance file takes about 15 minutes.
- Evidence comes from environment variables: `TRADE_EVIDENCE_REPORTS`, `TRADE_EVIDENCE_PAPERS`, `TRADE_EVIDENCE_RECORDS`.
- Speed: `node --experimental-strip-types scripts/measure-dealer-bi.mjs 12 out.json`, with the same template variable.
- Preview: build with `NEXT_DIST_DIR=.next-bi`, `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:5311`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=synthetic-key` and `APP_URL=http://127.0.0.1:4311`, then `scripts/dealer-bi-preview.mjs --start` with the same `NEXT_DIST_DIR`. The build rewrites `tsconfig.json` and `next-env.d.ts`; put them back. Never commit them with a private build folder in them.
- A new phrase on a screen or in the database without Hindi fails `tests/trade-hindi.test.mjs`.
- `node_modules` in `.worktrees/om-udyog` is a link to the main folder. Remove the link before deleting that worktree. `.worktrees/om-udyog-main` has its own.
- Helper scripts and logs are in a temporary folder that Windows may clear. They only wrap the commands above.
