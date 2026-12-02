# Procurement, accounting, and cash

1 December 2026. Finance was first reverified against `52df65c` and then checked on `44876d7`, which adds the quality, finishing, and traceability workstream.

| Item | Checked workflow | Desktop | Phone |
| --- | --- | --- | --- |
| FS-21 | Invoice ageing, broken promises, disputed receipts, reminders, and the dispatch credit gate | [Collections](collections-1280.png) | [Collections](collections-375.png) |
| FS-25 | Downloaded voucher XML and reconciled a synthetic Tally trial balance against customer balances | [Reconciliation](tally-1280.png) | [Reconciliation](tally-375.png) |
| FS-28 | Supplier recommendation, weighed receipt and inspection, three-way match, posted bill, supplier payment and expense link | [Purchase trace](procurement-1280.png) | [Purchase trace](procurement-375.png) |
| FS-49 | Invoice reference explains an incoming match. Accounts confirmed the outgoing bank debit tied to the posted payment. | [Bank matching](bank-matching-1280.png) | [Bank matching](bank-matching-375.png) |
| FS-73 | The recorded bank balance, receipts, payables, and 13 forecast weeks feed the closing balances and cash-floor alerts | [Cash forecast](cash-forecast-1280.png) | [Cash forecast](cash-forecast-375.png) |
| FS-76 | Live blockers prevent the period lock until a separate reviewer approves an exception covering the current records | [Month checks](month-close-1280.png) | [Month checks](month-close-375.png) |

[Confirmed supplier bank debit](bank-debit-reconciled-1280.png) · [Month lock after separate approval](month-closed-375.png) · [Invoice with payment link and UPI QR](invoice-upi.png)

The screenshot harness runs the application's finance components and server actions with synthetic users, records, and role checks. The invoice screenshot uses the application's PDF writer with a synthetic merchant. The browser verified that each page fits its viewport. The close test also read the stored books-lock date after the UI confirmed the close.

## Integration fixes

- The morning cron configured in `vercel.json` now runs the optional bank import. The authenticated hourly route remains available for deployments that schedule it.
- Month close counts a dispatch as unbilled when the linked invoice is a draft, cancelled, deleted, or dated after month end. Goods-receipt counts and their approval fingerprints use supplier bills posted for the period under review.
- Applying an advance receipt no longer invalidates its Tally cash voucher or causes a false month-close blocker. A change to the exported amount or other voucher data still triggers review.
- A closed month shows the recorded lock date. The checklist closes its exception controls and preserves earlier approvals for review.

## Verification

- All 71 focused checks passed on the combined source. They covered finance, invoice PDFs, purchasing, banking and month close, plus two checks for forecast history and actuals.
- The disposable PostgreSQL 18.3 run replayed all 377 baseline and migration files and verified finance RLS, RPC grants and the close contract.
- `npm run lint`, `npm run typecheck` and `npm run build -- --webpack` passed on the combined source.
- The earlier repository-wide `npm test` run on the press baseline plus the initial finance changes recorded 3,792 passes and 90 failures. The final focused rerun resolved the new finance fixture failure and the bank matching test's month-boundary assumption. The broader run also recorded existing browser fixture, navigation and assertion failures.

## Release acceptance

Factory acceptance needs Omalco accounts to verify a real statement and merchant settlement, import the voucher into TallyPrime and reconcile it, and close a staging month with separate accounts and approval logins.

The finance and cost/KPI branches both contain a migration numbered `20261130100000`. The earlier cost rollout recorded a split hosted application. The current hosted migration ledger needs a fresh comparison before rollout, including object definitions as well as migration names and versions. This verification used a disposable local database.
