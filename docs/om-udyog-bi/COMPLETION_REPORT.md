# Completion report: dealer system and reporting (Om Udyog)

State on 2026-12-25. This one file holds the closing documents the master prompt asks for in section 58. The status of each of the 340 requirements is in [REQUIREMENTS_TRACKER.md](REQUIREMENTS_TRACKER.md).

## 1. Result

- The development is finished, reviewed and tested. The scope of the tests was the dealer system and its links with ExtrusionOS, not all of ExtrusionOS.
- All 25 dealer database files, `20261224300000` to `20261224680000`, are on the hosted project since 2026-12-25. The last one, `680000`, completed the five partly built requirements: piece codes and labels (7, 215), quotation revisions with new prices (138), debit notes to customers (186), Omalco's profit beside the dealer's (322).
- One more file, `20261224690000`, came out of the review of the pull request: a stored paper shows a reader only the money that its record would show. It passed a rehearsal on the hosted project and is **not applied there yet**.
- The app code is committed on the branch `release/om-udyog`, which already holds the latest `main`. It is pushed as pull request 44, **not merged and not deployed**. Until it is deployed nobody can use the new screens.
- There is no dealer on the live system yet.

## 2. Database changes

All files only add. No table, column or record was removed. Never edit them again; a change needs a new file.

| File | Adds |
|---|---|
| `390000_trade_daily_work` | Tasks for named people, one-step receiving, accessories from a list |
| `400000_trade_money_papers` | Supplier bills and payments, statements, receipts |
| `410000_trade_movement_ledger` | The movement ledger with reversals |
| `500000_trade_books` | Accounts, vouchers, closed months, bank and GST statements, targets, planning, statutory records |
| `510000_trade_facts` | 35 shared data sets with the formula and right of every field, and one safe query function |
| `520000_trade_papers` | 124 forms: numbering, approval, revision, sealed copies |
| `530000_trade_intelligence` | Analyses, alert rules, report schedules |
| `600000_trade_floor` | Picking and loading by scan, rack audits, problems from the floor |
| `610000_trade_watch_floor` | Nightly checks, late work, limits |
| `620000_trade_find` | Search, "do we have it", other names of a product |
| `630000_trade_reach` | Phone alerts, order-ready messages |
| `640000_trade_packs` | Management packs |
| `650000_trade_inbox` | A dealer's own WhatsApp number and email address, conversations, customers' files, uncertain delivery |
| `660000_trade_sales` | AI sales: rules, questions, proformas, the customer's yes, reminders, emergency stop |
| `670000_trade_lengths` | Minimum for one length, counts by category, the usual length, more figures on the AI sales page |
| `680000_trade_pieces_revisions` | A code for every piece, quotation revisions, debit notes to customers, both profits side by side |
| `690000_trade_paper_money` | A packing slip and the other papers of the store no longer hand the rates, totals and payments of a bill to people who may not see them. **Not applied to the hosted project yet** |

`650000` to `670000` were built by the session "Missing features build" and reviewed and tested again here before they went live.

`630000` was changed before going live: the hosted project already held a newer version of `fs_comms_worker` than this branch, and the first rehearsal stopped there. It now works with both.

## 3. Code review: faults found and fixed

| Fault | Effect |
|---|---|
| Reports read the same history again for every line | The slowest report took 138 s on a large book, now 2.8 s |
| A report file stopped at 5,000 lines without saying so | Excel, CSV and PDF files now hold up to 50,000 lines |
| Last margin showed 0 for a sale below cost | The real, negative margin is shown |
| A second quotation email to another address was sent but not recorded | Recorded |
| Two evidence uploads in a row could count as one request | Each file has its own request |
| The offline copy lacked the floor page | Added |
| A voucher number could be used twice under load | A unique index prevents it |
| Chart marks were announced wrongly to screen readers | They are buttons with a name |
| The message "database upgrade is missing" named old files | Corrected |
| An emailed file whose name began or ended with a space was not stored; the customer would have been asked to send it again | The name is cleaned before it is compared |

No security fault was found.

## 4. Test results

Run on the exact files that went live, with invented data.

| Check | Result |
|---|---|
| All 32 dealer test files | 252 of 252 |
| Reports, forms, records, packs and Hindi, repeated on the final code | 87 of 87 |
| Search, phone alerts, packs, floor and events on the corrected `630000` | 60 of 60 |
| Unit, reporting unit, Hindi and packs, after the last screen changes | 49 of 49 |
| ExtrusionOS tests of the parts this work touches (68 files) | 641 of 641 |
| Simultaneous actions on PostgreSQL 18.3, all 567 migrations replayed | 16 of 16 |
| Dealer workflows in a real browser on the production build | 49 of 49, twice, each on fresh data |
| Every report, dashboard, form and entry page in a browser | 277 pages, no fault |
| Accessibility scan of thirteen screens | No serious fault |
| Types, lint, production build | Pass; 5 lint warnings about unused names, no errors |

Run again on the final code with `650000` to `670000`:

| Check | Result |
|---|---|
| All dealer test files | 305 of 305 |
| ExtrusionOS tests of the parts this work touches (68 files) | 641 of 641 |
| Simultaneous actions on PostgreSQL 18.3, all 570 migrations replayed | 21 of 21 |
| Dealer workflows in a real browser on the production build | 57 of 57 |
| Types, lint, production build | Pass; 2 lint warnings about unused names, no errors |

Run on `release/om-udyog`, the dealer work with `680000` merged with `main`. This time the complete ExtrusionOS suites ran:

| Check | Result |
|---|---|
| Unit tests | 1,616 of 1,616 |
| Database tests, all of ExtrusionOS with the dealer system | 2,586 of 2,586 |
| Browser tests of ExtrusionOS | 748 of 748 |
| Simultaneous actions on PostgreSQL 18.3, all 572 migrations replayed | 23 of 23 |
| Dealer workflows in a real browser on the production build | 60 of 60 |
| Every report, dashboard, form and entry page in a browser | 277 pages, no problem |
| Types, lint, production build, first-load size | Pass; 2 lint warnings, no errors |

The browser script itself had faults (it read pages before they had loaded, and expected older wording). They were corrected in `scripts/verify-dealer-ims-browser.mjs`.

## 5. Check of the live database

| Check | Result |
|---|---|
| Migration ledger | The 25 dealer files to `680000` are present; `690000` is not applied yet |
| Functions, columns and indexes against the rehearsal | Identical |
| Dealer tables | 85, all with row level security, none open to a client role |
| Functions a signed-in person can call | 6 gateways only. The workers are open to the service role only |
| Internal functions a client can run | 0 of 329 |
| Functions without a fixed search path | 0 |
| Supabase security advisor | No error for the dealer system. Its 6 warnings are the 6 gateways, which is intended |
| Trial dealer: onboarding, receipt, sale, reports, invoice paper, integrity, night run | Works in 1 second; rolled back, nothing left behind |
| Trial conversation: a message becomes an enquiry, the AI's proforma is priced and queued for sending, CONFIRM makes one order, a person answers, emergency stop, STOP | Works; the model's answer and the sending were played by the test, nothing left the system; rolled back |
| Storage for customers' files | Private, 15 MB a file, no access rule for clients |
| A signed-in client reads a table; an anonymous visitor reads | Both refused |

## 6. Speed

Measured on 40 copies of the invented year: 8,610 documents, 9,676 bundles, 14,637 movements. Database time only.

| | Before | After |
|---|---|---|
| Slowest of 221 reports, dashboards and pages | 137.6 s | 2.8 s (monthly capital allocation) |
| Most purchase reports | about 24 s | under 1.2 s |
| Half are within | not measured | 70 ms |
| 95% are within | not measured | 1.2 s |

1,011 totals were compared before and after; all are equal.

## 7. Known limits

- 9 requirements wait for the dealer's accountant, who must confirm the GST wording. 1 (making an e-way bill) needs the dealer's login to the government portal.
- E-way bills and e-invoices are recorded, not filed. Bank and GSTR-2B come from CSV files.
- Payments to suppliers settle the oldest bill first.
- Scheduled mails hold a link, not the file.
- Never tried live: outgoing and incoming email, a dealer's own WhatsApp number, the AI model, phone alerts, file storage, label printers, phone camera, PIN sign-in. The Hindi needs a reader.
- AI sales is off for every dealer until its administrator switches it on. Begin with the trial mode, which sends nothing.
- The other limits are in section 7 of the [handover](HANDOVER.md#7-known-limits).

## 8. Ready to deploy?

The database is ready. The app needs, in this order:

1. The owner's word to push `release/om-udyog` and merge it into `main`. It also carries the Reports & Documents Centre. A push to `main` deploys the live app.
2. Deployment with the settings listed in [OPERATIONS.md](../dealer-ims/OPERATIONS.md): delivery cron, email in both directions, WhatsApp, the AI key, push keys.

Until then the live app runs as before. The hourly dealer jobs find no dealer and do nothing.

## 9. Ready for a pilot?

Technically yes, after the deployment. The business must first:

1. Name the first dealer and give its legal name, GSTIN, address, bank details and terms.
2. Let the accountant approve the invoice, challan, credit note and GST reports.
3. Set discounts, credit limits, saw kerf, shortest remnant and the days for slow and dead stock.
4. Go through the acceptance checklist in [VERIFICATION.md](../dealer-ims/VERIFICATION.md) with the real people and devices.
5. Give a new stock export for the cutover.

It is not ready for unsupervised production use before that checklist is done.
