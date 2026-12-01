# Procurement, accounting, and cash

FS-21, FS-25, FS-28, FS-49, FS-73, and FS-76 from `FABLE_SUGEGSTIONS.md`. The integration baseline is `origin/main` at `a289f9e`. The original checkouts contain separate work in progress, so the finance changes were reconciled and tested against a clean source export.

The [1 December 2026 verification](2026-12-01/README.md) supersedes the original local results below and includes fresh desktop, phone, and invoice evidence.

| FS | Workflow and evidence |
| --- | --- |
| 21 | Collections exposes invoice ageing, salesperson, expected payment dates, broken promises, disputes, agreed interest estimates, and confirmed MSME deadlines. It links to credit approvals, receipts, and statements. The credit gate blocks an unpriced shipment when an active credit limit applies. [Desktop](collections-1280.png) · [Phone](collections-375.png) |
| 25 | Tally export includes posted supplier payments, stable voucher identity, the file SHA-256, and the existing TDS journal treatment. Customer trial balance rows show differences against ExtrusionOS and report changes to the exported voucher set. [Desktop](tally-1280.png) · [Phone](tally-375.png) |
| 28 | A current supplier recommendation creates a draft PO. PO rates can capture a metal reference and scrap grade discount. A scrap receipt records weighbridge measurements, deductions, and a supplier inspection photo. Accepted quantities feed the three-way match. A separate approver can accept the exact monetary variance. Accounts can trace expense payments, supplier credits, tax review, and existing MSME deadlines. [Desktop](procurement-1280.png) · [Phone](procurement-375.png) |
| 49 | An invoice carries a UPI QR and payment link when a merchant is configured. The importer recognises the invoice reference, proposes the receipt for review, and lets accounts reconcile bank debits with posted payments. An authenticated HTTPS feed can use the same importer. [Desktop](bank-matching-1280.png) · [Phone](bank-matching-375.png) · [Invoice PDF](invoice-upi.png) |
| 73 | The 13-week view uses promises, disputed amounts, matched bills, supplier delivery commitments, and the recorded closing balance. It retains manual opening balances and forecast-versus-actual comparisons. [Desktop](cash-forecast-1280.png) · [Phone](cash-forecast-375.png) |
| 76 | Month close includes IRNs, late jobs, outgoing bank payments, Tally trial balance, and changed vouchers alongside the existing operational checks. An independently approved exception is tied to the exact open records. [Desktop](month-close-1280.png) · [Phone](month-close-375.png) |

The screenshots use synthetic records. Chromium exercised the application components and server actions against a replayed PostgreSQL-compatible database with the application's role checks.

## Local verification

- Replayed 329 SQL files on the combined history in PGlite and native PostgreSQL 17.12. The native run also checked row-level security and RPC grants.
- Passed 77 finance workflow checks and 54 adjacent regression checks. Chromium exercised the finance screens at 1280 px and 375 px. Additional checks covered stores and accounts access and verified the payment link in an issued invoice PDF.
- The repository-wide `npm test` run passed 3,829 of 3,842 checks. The final focused run passed all 13 previously failing checks plus the five finance scenarios. The fixes cover Tally validation wording, versioned migration and Windows SQL assertions, and browser fixture boundaries. Two mobile timeouts passed on retry.
- Passed TypeScript, lint and the production Webpack build. Lint reported two existing navigation warnings.

## External configuration

Invoice payment uses the merchant UPI ID and payee name configured in Payments → Bank statement. `FINANCE_PAY_LINK_ORIGIN` and a server-side `FINANCE_PAY_LINK_SECRET` of at least 32 characters enable an HTTPS payment link that reads the current outstanding amount. The UPI QR uses the same invoice reference for receipt matching.

The morning cron runs the bank adapter when configured. An hourly cron invocation also runs it. The adapter expects an authenticated HTTPS endpoint returning UTF-8 CSV with `Date,Narration,Reference,Credit,Debit` columns, dates in `YYYY-MM-DD`, and a transaction UTR when available. A successful response may include `X-Closing-Balance` for the final transaction date. A `204` response indicates no new data. The company, accounts actor, and account label are supplied using the finance bank environment variables in `.env.example`.

The Tally reconciliation file uses `Ledger,Closing Debit,Closing Credit` or `Ledger,Closing Balance`, with supported signed or Dr/Cr amounts. Use the TallyPrime voucher GUID overwrite option when reimporting a previously imported voucher. [TallyPrime import configuration](https://help.tallysolutions.com/getting-started-with-importing-data-into-tallyprime/)

## Acceptance

Hosted migration, real bank connectivity, merchant settlement, and a TallyPrime import into the factory's books require the corresponding production configuration and operator acceptance.
