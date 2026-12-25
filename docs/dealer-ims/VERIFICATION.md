# Verification, limits and acceptance

Run on 25 December 2026, on local databases with synthetic data unless a line says otherwise. Nothing here is evidence of production use. The earlier run on the files that are live is in the [completion report](../om-udyog-bi/COMPLETION_REPORT.md).

## Test results

| Check | Result |
|---|---|
| Dealer system database tests, on the replayed migration chain | All 30 test files pass, with every person signed in as a real dealer login |
| Dealer system unit tests | All pass, including ones that fail when a screen phrase, a database sentence or an alert has no Hindi, or a printed page lacks a letter |
| Simultaneous sessions on PostgreSQL 18.3 | 23 of 23: sales, reservations, approvals, offline sales, PINs, scans against a dispatch, rack audits, the night run, messages, phone alerts, customer messages counted once, one proforma and one order from several workers, the emergency stop against two senders, the last place in a bin, a counted difference against "the rest is as recorded", piece codes given twice, a debit note against a cancellation |
| Screens driven as real roles on the production build | 60 of 60 workflows, in English and Hindi and at phone width, with the pictures looked at |
| All 572 migrations on an empty PostgreSQL 18.3 | Applied |
| Full unit layer | 1,616 of 1,616 |
| Full database layer | 2,586 of 2,586 |
| All existing browser tests of ExtrusionOS | 748 of 748 |
| Type check, lint, production build | Pass |
| Migration rehearsal with a real backup | 24 December 2026: pieces equal, no ledger fault. See [MIGRATION.md](MIGRATION.md) |

## Not tested live

These parts are built and tested against stand-ins. The settings show when one of them is not set up.

| Part | What it needs |
|---|---|
| A dealer's own WhatsApp number, sending and receiving | A number in the WhatsApp account, approved templates, the webhook |
| Enquiries by email | An incoming address, the mail provider's webhook and its secret |
| Reading of messages by the AI | A live key |
| Phone alerts | Push keys and real phones |
| Sound, vibration, camera and the share sheet | Real phones |
| Photos and customers' files on hosted storage | The deployed app |

## Stock reconciliation

After every step the database compares each bundle with its ledger account and its reservations; a difference stops the transaction. The Inventory audit report runs the same comparison for the whole dealer. It returned no fault after every test, after the race checks and after the migration rehearsal.

## Security review

| Point | Finding |
|---|---|
| Tables | 85 of 85 have row level security and give no right to any client role |
| Functions | No internal `trade_*` function can be called by a client. `trade_command` and `trade_read` need an active login of Omalco or of an open dealer; anonymous visitors are refused |
| `security definer` functions | All have a fixed `search_path` |
| Dealer | Taken from the signed-in person. A dealer login that names another dealer is refused. Tests try stock, documents, bundles, scans, customers, suppliers, payments, files, reports and labels across two dealers in both directions |
| One leak found and closed | The first version of the dealer customer list was limited to the company, not the dealer. The isolation test caught it; keys across dealer and record were added so it cannot be written either |
| Older leaks found and closed | About 50 Omalco tables, three views, branch names, the change log and three file stores were readable by any dealer login. Closed for dealers; Omalco staff are unaffected |
| Dispatches | A dealer login has no row of any dispatch table or file. It sees its own dispatches through `trade_read` only. Tested with two dealers and an ordinary customer, by list, by number, by table, by file and by every function that takes a dispatch (OU-L01, L02, B) |
| Service role | Used on the server only: evidence files after the person's own read of the record, logins the database already approved, PIN sign-in, sending messages |
| PIN | Works only with the key of a registered computer, only for active staff of that dealer. Stored as a bcrypt hash. Wrong tries are counted even when sent together. The route is rate limited |
| Copy on a device | Chosen by the person, limited to their sites and rights, removed at sign-out and at a PIN switch. A lost device that is still signed in shows prices, stock and customer phone numbers of those sites |
| Files | Private bucket, 4 MB, type read from the bytes, served with `nosniff`, path never sent to the browser |
| AI | The key stays on the server. Phone numbers, emails and GSTINs are removed before a message leaves. The model has no tools and cannot write. Two switches must be on |
| Incoming messages | WhatsApp only with a valid signature, email only with the secret of the webhook. The number or address decides the dealer, never the text. One message id counts once. Files are typed from their bytes and served only after the person's right to the conversation was checked |
| AI and messages to customers | The model writes no text to customers, gives no price and approves nothing; texts are fixed and prices come from the database. Every sending passes one gate in the database that knows the trial, the approvals, STOP and the emergency stop |
| Prompt injection | A section the customer did not write is refused by the database, whatever the model returns |
| Spreadsheet files | Cells that start like a formula are neutralised |
| Refused attempts | Written to the audit trail and raised as an alert |
| Secrets | None in the code, the tests or these documents |

Not done: a penetration test, and a check of the hosted project's own settings.

## Status by the brief's four categories

| Category | Items |
|---|---|
| Implemented and tested | Stock, bundles and QR, receipts, cutting, transfers, counts, corrections, returns, counter sales, pricing, credit, orders and picking, purchasing, Omalco supply and traceability, disputes, day closing, accounting entries, procedures, alerts, roles, tasks for named people, accessories from a list, the file list, receiving in one step, dashboards, 64 reports and documents, the movement ledger of the earlier system, migration tool, rack audits, problem reports, scan rule, nightly check, late work, availability with dates, floor mode, order-ready messages, combined reports, customer messages, AI sales with approval and emergency stop |
| Implemented, awaiting validation | Everything under "Not tested live", PIN sign-in on the hosted project, offline work on the real counter devices, camera scanning and label printing on real devices, evidence files on hosted storage, the 20:00 summary, Hindi wording, ledger names for the accountant |
| Blocked | Cutover (needs a new export and the owner's decisions), deployment (needs the owner's approval) |
| Not implemented | Hindi on Omalco's own pages and on papers sent to customers |

## Known limits

- Accounting entries are an export for accounting software, not a statutory ledger. GST returns, e-invoices and e-way bills are not filed; an e-way bill number can be recorded.
- Slow, dead, escalation and tolerance limits stay empty until management sets them.
- An import of opening stock has no cost until finance enters it, so stock value and margin show what is missing.
- A full count freezes the whole site, including its receiving area.
- A posting day belongs to India time. A closed day can be reopened only on the same day.

## Decisions the owner must make

1. Which dealers to add first, their short codes, and whether any of them is part of the Omalco legal entity instead of a separate business.
2. For each dealer: legal name, GSTIN, address, bank details and terms to print.
3. Which Omalco customer record stands for each dealer. A match by GSTIN is linked on its own.
4. Saw kerf, shortest useful remnant, weight tolerance.
5. Discount limit of each role, and the credit limit and days of each customer.
6. Days for slow and dead stock, and the hours after which each alert escalates.
7. Who holds which role at which site.
8. Whether customer messages may go to the external AI service.
9. The cutover date, after which the earlier system is read-only.

## Acceptance checklist

Do each step on a staging copy, as the named role.

- [ ] Omalco owner: add two dealers and a login for each owner. Delete a third one made by mistake.
- [ ] Each dealer owner: sign in and try to open billing first; only the onboarding opens. Enter the business details, two bank accounts and the stores, confirm, then add people and rules. Check both accounts on a printed bill.
- [ ] Both dealer owners: try to find anything of the other dealer.
- [ ] Storekeeper: receive a supplier delivery with one short and one damaged bundle. Another person approves. Print and scan the labels with a phone.
- [ ] Storekeeper: put a bundle in a rack by scanning both codes.
- [ ] Counter: sell by pieces, by kg and one single piece. Take cash and UPI in one bill. Check the GST with the accountant.
- [ ] Counter: sell to a customer in another state and check IGST.
- [ ] Sales: turn a real customer message into a proforma. Correct one line. Send it. Convert it to an order.
- [ ] Storekeeper: pick the order; try a wrong bundle first.
- [ ] Warehouse Manager: transfer to another site with one piece missing on arrival, then resolve it.
- [ ] Cutting: cut a bar, measure the remnant and find it in stock.
- [ ] Counter: take back sold material. Another person inspects it. Check the credit note.
- [ ] Omalco: supply a dealer's request, then receive it at the dealer and trace a bundle back to its heat.
- [ ] Two people: do a blind count with a real difference and have a third approve it.
- [ ] Finance: receive a part payment, refuse a credit request, export the entries and load them in the accounting software.
- [ ] Supervisor: close the day. Try to bill after closing.
- [ ] Counter: keep a copy on the device, switch the internet off, make two sales, switch it on and check the two bills.
- [ ] Two counter staff: set PINs and switch on the shared computer. Leave it alone until it locks.
- [ ] Dealer owner: reset a staff password.
- [ ] Sales: record a customer's consent and check that the proforma arrives on the phone. Reply STOP and check that the next one does not.
- [ ] Omalco: record a dealer's WhatsApp number and address. Send a message from a private phone and find it in Customer messages of that dealer only.
- [ ] Dealer owner: run AI sales as a trial for a week, read what it would have sent, then switch to "A person approves each message". Press the emergency stop once.
- [ ] Storekeeper: turn on phone alerts, put ten bundles on their racks in one go, audit a rack and share a PDF from the phone.
- [ ] Someone who works in Hindi: read every page in Hindi and list the words to change.
- [ ] Everyone: try something the role must not do.
- [ ] Owner: compare the dashboards with the day's papers.
- [ ] All: repeat the migration rehearsal with a new export and accept the differences in writing.
