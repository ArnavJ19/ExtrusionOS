# Architecture

## Decisions

| Decision | Reason |
|---|---|
| Each dealer (`dealers`) has one unit (`trade_units`): a complete system with its own sites, customers, suppliers, products, prices, staff, numbers and records | Omalco adds a dealer in one step, and nothing is shared by accident |
| Dealer customers and suppliers have their own tables (`trade_customers`, `trade_vendors`) | Omalco's customer and vendor lists stay Omalco's, and no dealer sees another's |
| Dealer people use the existing dealer logins. `dealer_admin` runs the dealer; `dealer_staff` get one or more of 16 roles | One login system. Omalco staff can also be given a role at a dealer |
| A dealer is normally a separate business (`separate_entity`); only the owner can record one as part of Omalco | It decides whether an Omalco tax invoice or a challan covers a supply |
| Section weights come from the shared profile master | One kg/m per section |
| One stock ledger. Each bundle has an account in `stock_ledger_accounts` (`material_kind = 'trade_stock'`) and posts to `stock_movements` | No second ledger to reconcile. `trade_movements` is the business header of the same posting |
| Dealer bundles are never Omalco `profile_stock_batches` | Factory planning cannot see or allocate traded stock, and the other way round |
| All documents share `trade_docs` and `trade_doc_lines` with a table of allowed status changes | One set of locks, numbers, approvals and history for 19 document types |
| Tables are closed to every client role. Two functions are the only way in | Rights are checked in the database for every caller, not by hiding buttons |

## How dealers are kept apart

1. The signed-in person decides the dealer. A dealer login has exactly one; naming another is refused.
2. Every query inside `trade_command` and `trade_read` is limited to that dealer.
3. Foreign keys on dealer and record together make it impossible for a document, bundle, price, payment or role to name another dealer's customer, supplier, product or site. Even the table owner cannot write such a row.
4. A dealer login does not see Omalco's WhatsApp inbox, internal procedures, job, die and billet numbers, free finished stock, staff or branches.
5. Omalco's own tables are closed to dealer logins as well. Older read policies checked only the company, so a dealer login could have read suppliers, production, foundry and other dealers' order history through the data API. Restrictive policies (`omalco_only_boundary` and the `dealer_*_boundary` set) close them, and test OU-D11 fails if a new table is left open. Since `20261224700000_dealer_login_boundary.sql` they cover every action, not only reading, and a dealer login whose dealership was removed is refused instead of being treated as Omalco staff (`tests/dealer-login-boundary-sql.test.mjs`).
6. Omalco's owner and admins can open any dealer. Each page sends the dealer it was opened for, so two browser tabs cannot mix.

Removing a dealer: with nothing recorded it is deleted completely. Otherwise it is closed: its logins stop, nothing can be entered, all records stay readable for Omalco, and it can be reopened.

## Omalco's dispatches to a dealer

There is one dispatch system: Omalco's. It covers the way from Omalco to the dealer. A dealer's deliveries to its own customers stay in its own system.

1. **Order.** A dealer's request becomes a priced Omalco order (`replenish.supply`). Finished bundles are reserved on it, the rest is made. `trade_supply_orders` holds the store it goes to; Omalco can change it until material leaves.
2. **Who sees it.** A dispatch belongs to the dealer whose Omalco customer placed the order. One customer can stand for one dealer only (unique index). A dealer login has no row of `dispatches`, `packing_list_items`, their history, amendments or files; it reads through `trade_read('omalco.dispatches')` and `('omalco.dispatch')`, which give the same refusal for another dealer's number and for one that does not exist. Staff limited to one store see that store's dispatches.
3. **Leaving.** The dealer's owner and stores staff are alerted when the status becomes dispatched. A failed alert never holds the vehicle.
4. **Receiving.** The posted receipt is compared with the manifest (`trade_dispatch_receipts`). Everything there, right and undamaged: the dispatch becomes delivered, with a delivery receipt in the name of the person who counted. Anything else: the dispatch stays open, Omalco is alerted, and it cannot be marked delivered until the owner, an admin, the factory manager or the dispatch manager has checked it and written what was agreed.
5. **Omalco's own hold** (for example an overdue limit) never undoes the dealer's receipt. The dispatch stays open and shows the reason.

## Shared counters, messages and work without a connection

**PIN.** An administrator registers a computer in its own browser. The browser keeps a random key in a cookie that scripts cannot read; the database keeps only its hash. On that computer `/pin` lists the staff who set a PIN. A right PIN gives a normal session of that person, through a one-time token made and used on the server. Five wrong tries wait 15 minutes, fifteen remove the PIN. Setting a PIN asks for the password. Administrators and Omalco staff have no PIN.

**WhatsApp.** Triggers on documents and payments queue a message only when Omalco recorded an approved template, the dealer switched the rule on, and the customer's consent is recorded. The sender takes each message once, checks that it is still true (not cancelled, not paid, not expired), uploads the PDF to WhatsApp directly and reports back. It runs straight after the step that queued the message, and through `/api/cron/deliver` as a second chance. A reply of STOP ends the messages to that number. Messages leave from the one WhatsApp number of the server and name the dealer.

**Offline.** A person chooses to keep a copy on a device: stock, prices, customers and open work of their own sites, removed at sign-out. Without a connection the device accepts only physical facts: a counter sale paid in full, a scan, a rack move, a count, a pick, damage, a verified delivery line. Each waits with its own request key and is sent once.
- An offline sale is priced on the device by the same rules for the plain cases; discounts, credit, special prices and quantity prices wait for the connection. The customer gets a numbered slip that says it is not a tax invoice.
- When it arrives, the database prices and checks it again. If the amount and stock agree it becomes a bill. If not, nothing is posted: the slip stays on the Work offline page until someone bills it or records how it was settled.
- The posting day is the day it arrives. A day cannot be closed on a device that still holds unsent entries.

## Writes and reads

```mermaid
flowchart LR
  Screen --> Action["Server action (zod)"] --> Cmd["trade_command(command, payload)"]
  Cmd --> Ctx["Who is it, which unit, which sites, which rights"]
  Ctx --> Sop["Checklist gate"] --> Work["Command"] --> Post["trade_post: lot + movement + ledger"]
  Post --> Check{"Deferred check: lot = ledger, reserved <= quantity"}
  Check -->|agree| Commit
  Check -->|differ| Abort["Everything rolls back"]
  Screen --> Read["trade_read(view, params)"] --> Ctx
```

- `trade_command` needs a `request_id`. The same key returns the first result; it never posts twice.
- Prices, weights, GST and stock always come from the database. The browser sends products and quantities, and the fingerprint of the price it was shown. A changed price stops the bill.
- Posted documents, lines, movements, payments, accounting entries, checklists, messages, evidence and old records are append-only by trigger.
- Unknown cost is stored as unknown, never as zero, and is shown as such in values and margins.

## Main tables

```mermaid
erDiagram
  dealers ||--|| trade_units : "runs"
  trade_units ||--o{ trade_customers : "sells to"
  trade_units ||--o{ trade_vendors : "buys from"
  trade_units ||--o{ trade_sites : has
  trade_units ||--o{ trade_staff : "gives roles in"
  trade_legal_entities ||--o{ trade_units : owns
  trade_sites ||--o{ trade_locations : holds
  aluminium_profiles ||--o{ trade_products : "section weight for"
  trade_products ||--o{ trade_lots : "stocked as"
  trade_products ||--o{ trade_price_rules : "priced by"
  trade_products ||--o{ trade_cost_layers : "valued by"
  trade_locations ||--o{ trade_lots : stores
  trade_lots ||--o{ trade_lot_links : "split, merged, cut into"
  trade_lots ||--o{ trade_movements : moves
  trade_lots ||--o{ trade_reservations : "held for"
  trade_docs ||--o{ trade_doc_lines : contains
  trade_doc_lines ||--o{ trade_reservations : reserves
  trade_docs ||--o{ trade_approvals : "asks for"
  trade_docs ||--o{ trade_payments : "paid by"
  trade_docs ||--o{ trade_finance_postings : "accounted by"
  trade_docs ||--o{ trade_evidence : "proved by"
  trade_customers ||--o{ trade_docs : "billed in"
  trade_vendors ||--o{ trade_docs : "supplies through"
  trade_import_batches ||--o{ trade_import_rows : loads
```

All tables are named `trade_*`, with row level security on and no grant to any client role. The diagram shows the main ones; the full list with columns is in [`types/database.generated.ts`](../../types/database.generated.ts).

## Migrations

| File | Adds |
|---|---|
| `20261224300000_trade_foundation.sql` | Dealer units, customers, suppliers, sites, staff, products, locations, QR codes, documents, lots, ledger guards, approvals, status table |
| `20261224310000_trade_stock.sql` | Receipts, bundles, cutting, issues, corrections, transfers, counts, valuation |
| `20261224320000_trade_commercial.sql` | Prices, quotations, orders, picking, sales, returns, payments, accounting entries |
| `20261224330000_trade_supply.sql` | Adding, closing and deleting dealers, dealer logins, setup, products, racks, Omalco supply, purchasing, disputes, approvals, day closing |
| `20261224340000_trade_control.sql` | Procedures, alerts, enquiries and the AI boundary, evidence, scheduled counts, site minimums, the write gateway, the hourly sweep |
| `20261224350000_trade_reads.sql` | The read gateway, dashboards, report data, traceability, data migration |
| `20261224360000_trade_dispatch_link.sql` | Omalco's Dispatch for dealers: privacy, store of an order, departure alert, what a dealer's receipt does |
| `20261224370000_trade_service.sql` | Password reset, shared computers and PINs, WhatsApp messages, offline sales, search |
| `20261224380000_trade_onboarding.sql` | Business details, bank accounts and the lock until onboarding is complete |
| `20261224390000_trade_daily_work.sql` | Receiving in one step, work given to a person, accessories from a list, the file list |
| `20261224400000_trade_money_papers.sql` | Numbers for payments, customer statements, the supplier ledger with its accounting entries |
| `20261224410000_trade_movement_ledger.sql` | The movement ledger of the earlier system: pieces and kg before, after and left, for the bundle and for the product at its site |
| `20261224500000` to `20261224530000` | Reports and analytics; see [docs/om-udyog-bi](../om-udyog-bi/) |
| `20261224600000_trade_floor.sql` | Rack audits, the scan rule, problem reports, where an alert leads |
| `20261224610000_trade_watch_floor.sql` | The nightly stock check, patterns worth a look, late work, the job `trade-clock` |
| `20261224620000_trade_find.sql` | Stock at every site with what is on its way, forgiving search, recently used items, the counts of floor mode |
| `20261224630000_trade_reach.sql` | Telling a customer that the order is ready, alerts on a dealer's phones |
| `20261224640000_trade_packs.sql` | What the combined reports need beside the shared figures, the Monday notice |
| `20261224650000_trade_inbox.sql` | A dealer's own number and address, conversations, files of customers, the list of jobs, uncertain delivery |
| `20261224660000_trade_sales.sql` | AI sales: rules, steps, readings, questions, papers, the yes, reminders, the emergency stop |
| `20261224670000_trade_lengths.sql` | Minimum for one length, counts by category, "the rest is as recorded" without overwriting, the usual length for enquiries, the figures of the AI page, the maker of papers that no person made |
| `20261224680000_trade_pieces_revisions.sql` | Codes for single pieces, quotation revisions with their own prices, debit notes to customers, the profit of Omalco and the dealer side by side |
| `20261224690000_trade_paper_money.sql` | One rule for who sees the money of a document, used by the document and by every stored paper made from it |
| `20261224700000_dealer_login_boundary.sql` | Closes Omalco's own tables and files to dealer logins for every action, and refuses a dealer login that has no dealership |

All are additive. Changes to existing objects: the view `private.fs_stock_sources` gains one source, `entity_types` gains one row, and triggers stop a dealer's site from being used as an Omalco stock branch.

## Work on the floor

- **Scan rule.** `private.trade_scan_rule(unit)` reads the setting. A line of a sale or issue carries `scan`; `private.trade_line_scan` accepts it only if it is a live label or code of the bundle the line takes. Loading and unloading of a transfer are stored on its lines (`loaded_at`, `unloaded_at`), and the transfer cannot leave or be closed as complete without them.
- **Audits, problems and flags are records.** They are append-only and never call `trade_post`. A decision on a flag is added once; a guard refuses any other change.
- **Clock.** `private.trade_clock_unit` runs the night check from 02:00 and the morning list from 09:00, India time. It runs from `trade-clock` at half past each hour and from the hourly check, so a missed hour is made up. One row for each day and one notice for each manager and day make a second run harmless.
- **Search.** `private.trade_find` gives each product a rank: number, number without prefix and spaces, other name, start of number, name, one wrong digit, similar name. The last two are marked `near`; the screen never picks them by itself.
- **On its way.** `private.trade_availability` joins transfers in transit, open purchase orders and Omalco supplies. Other sites are totals only.

## Helpers for everyday work

- **Put on racks** (`/ims/putaway`). `lib/trade/putaway.ts` plans a place for each waiting bundle: first where the same section lies, then by order of the racks, within the limits of the bin. The plan is a proposal. Each move is an ordinary `lot.move`, and the database checks the bin again under a lock, so two people cannot fill the last place.
- **Undo a move** is a second `lot.move` to the old place.
- **Unfinished entries** (`lib/trade/drafts.ts`) lie in the browser under the person and the dealer. They hold what was typed; prices, stock and tax are worked out again by the database when the entry is continued. Sign-out and a PIN switch remove them.
- **Several approvals** and **the rest of a count** send one command for each record with a request number of its own. A broken connection stops the row; pressing again repeats nothing.
- **A minimum for one length** is counted in pieces and compared with free stock of that length only.

## Messages and phone alerts

- **Order ready.** An order whose lines are all picked carries `ready_key`, made from what was picked. `order.told` stores who told the customer, how and when, with that key; when the picking changes, the key differs and the screen asks again. The message holds the order, the items and the site, never a price. The automatic kind goes through `trade_outbox` like the others and needs the same consent.
- **Phone alerts.** One subscription for each device in `web_push_subscriptions`. A notice of a dealer (`trade_%`) is copied to the delivery queue only for an active login of that dealer that switched a phone on. `private.trade_push_text` writes what a locked screen may show: the kind of work and the site. From 21:00 to 07:00 only critical notices ring; the others wait until 07:00.

## Customer messages and AI sales

```mermaid
flowchart LR
  W[WhatsApp or email webhook<br/>signature or secret] --> R[receive: the number or address<br/>decides the dealer]
  R --> E[conversation, message, enquiry]
  R --> F[files: fetched, typed by content, read]
  E --> J[(trade_jobs)]
  J --> M[model reads the text]
  M --> D[database checks every line:<br/>words of the customer, product, stock, price]
  D -->|unclear| Q[question]
  D -->|complete| P[proforma]
  Q --> O[(trade_outbox)]
  P --> O
  O -->|allowed or approved| S[sent]
  E -->|clear yes| A[accepted, order]
  D -->|anything else| H[a person]
```

- **Receiving.** `trade_inbox_receive` takes the dealer from `trade_channels`. A message id counts once. STOP ends all messages to that contact; only a person can allow them again, with a note.
- **Files.** The type is read from the bytes. What cannot be read with certainty is kept and marked for a person; nothing is guessed. Files lie in the private bucket and are served by `/api/ims/inbox/file` after the person's own right to the conversation was checked.
- **Jobs.** A job has a lease and is done once. A second report under an old lease changes nothing. A reading that a newer message overtook counts for nothing.
- **What the model does.** It returns the words it read, as in "AI reading of enquiries" below. It does not write to customers: questions, papers and thanks are fixed texts in English and Hindi, in `trade_sales_text`.
- **The yes.** `trade_sales_yes` accepts only a message made of words of agreement with a clear one among them, answering a paper that was sent and is still valid. A bare "ok" is asked back once. Everything else goes to a person. A yes by email counts only when the mail provider proved the sender.
- **Sending.** Everything goes through `trade_outbox`. `trade_sales_gate` decides between sent, held for approval and trial. A connection that breaks while sending makes the state "not certain"; a person records what is true.
- **Emergency stop.** It sets one row that every step reads under a lock. What waits is held, planned work is cancelled, and nothing leaves until the dealer's administrator starts the AI again.

## Combined reports

`lib/trade/packs.ts` lists the ten reports. Each names the figures it needs from the shared reporting layer (`bi.batch`) and the parts it reads from the ledger (`pack`), and returns blocks of cards, charts and tables. The screen (`/ims/packs/[id]`) and the PDF (`lib/trade/pack-pdf.ts`) draw the same blocks, so they cannot differ. A figure the role may not see is named as hidden, never shown as zero. The comparison with the earlier PDFs is in [COMBINED_REPORTS.md](COMBINED_REPORTS.md).

`private.trade_weekly_note` runs with the clock: from 08:00 on Mondays, once for each week and person, it tells the dealer's owner, or Omalco's owner where the dealer has none.

## Onboarding

A new dealer enters its complete business details before any work: legal name, type of business, GSTIN or PAN, contact, address, at least one bank account and one store, and a confirmation.

- The lock is in `trade_command` (`trade_onboarding_gate`). Until `trade_units.onboarded_at` is set, only the setup commands are accepted, from the dealer and from Omalco. The dealer's pages all lead to `/ims/onboarding`.
- GSTIN: check digit, state and PAN must agree. It cannot change once a bill was posted.
- `trade_bank_accounts` holds up to 20 accounts. One is the main one. Accounts marked for printing appear on quotations, orders and bills, the main one first. The last account cannot be removed.
- Only the dealer's owner and Omalco's owner and admins see or change these details; staff see what a bill prints.
- On completion Omalco is told, empty fields of its dealer record are filled, and a missing or different GSTIN on the linked Omalco customer is pointed out. The customer record itself is never changed by a dealer.

## API

| Route | Use |
|---|---|
| `rpc/trade_command` (`p_command`, `p_payload`) | Every change. Signed-in staff only |
| `rpc/trade_read` (`p_view`, `p_params`) | Every read. Signed-in staff only |
| `rpc/trade_staff_login` | A dealer's administrator requests a staff login of the own dealer; role and dealer are fixed by the database |
| `rpc/trade_search` | Dealer records for the search bar, within the person's dealers, sites and rights |
| `rpc/trade_staff_password_reset` | A dealer's administrator resets a staff login of the own dealer |
| `rpc/trade_pin_worker`, `rpc/trade_message_worker` | Server only (service role): PIN sign-in, sending of messages |
| `POST /api/pin` | PIN sign-in on a registered computer |
| `rpc/trade_inbox_worker` | Server only (service role): messages in, files, and the work of AI sales |
| `POST /api/whatsapp/webhook` | Meta's calls, signed; messages to a dealer's number go to that dealer |
| `POST /api/email/inbound` | Incoming email from the mail provider, with a secret |
| `GET /api/ims/inbox/file?id=…` | A file a customer sent |
| `GET /api/cron/deliver` | Every two minutes: fetches files, sends messages, runs AI sales |
| `POST /api/ims/pin`, `/api/ims/device`, `/api/ims/logins/[id]/password` | Own PIN, register a computer, new password |
| `POST /api/ims/command` | Entries that waited on a device; the same path as the screens |
| `rpc/trade_report_denied` | Records a refused attempt, because a refused command rolls back |
| `rpc/trade_sweep_run` | Service role only: expiry, reorder, overdue, escalation, scheduled counts, evening summary |
| `POST /api/ims/logins` | Creates a dealer login |
| `GET /api/ims/open?unit=…&to=…` | Opens a dealer for an Omalco user, or switches the language |
| `GET /api/ims/document/[id]` (`?list=picking`) | PDF of one document |
| `GET /api/ims/report/[id]?format=pdf\|xlsx\|csv` | Report file; the download is recorded |
| `GET /api/ims/packs/[id]` (`from`, `to`, `day`, `time`, `site_id`, `id`, `lang`) | PDF of a combined report; the download is recorded |
| `GET /api/ims/labels?ids=…&size=…` or `?location=…` | QR labels, 100x50, 75x50, 50x25 mm or A4 |
| `GET /api/ims/finance/[id]` | Accounting export |
| `POST`, `GET /api/ims/evidence` | Photo or PDF of one record, 4 MB, type checked from its bytes |

Commands are grouped by prefix: `dealer` · `unit entity settings site staff product location rack` · `receipt` · `lot cut issue adjust` · `transfer` · `count plan` · `sale challan` · `quote order reservation` · `return sreturn` · `customer vendor price payment` · `device pin message offline` · `replenish req po supply dispute` · `approval` · `day finance cost` · `enquiry ai` · `channel chat` · `alert sop evidence level` · `import`.

## AI reading of enquiries

The model receives the redacted customer message and a short list of section numbers and names that match it. It never receives stock, prices, cost or customer records. It returns the words it read; the database then resolves each section, refuses any section the customer did not write, checks stock and prices, and sends anything unclear to clarification. A person reviews, creates and sends the proforma. Text inside a customer message is treated as data, not as an instruction.

The default model is `nvidia/nemotron-3.5-super-vl-120b-a12b`, because the requested `nvidia/nemotron-3-ultra-550b-a55b` was listed as degraded when it was checked on 20 December 2026. `TRADE_AI_MODEL` changes it without a code change.

## Two languages

The database writes English only. `lib/trade/db-text.ts` turns its sentences into Hindi when they are shown: `hindi-db.ts` holds one line for each sentence, with a place for every filled-in part, and `hindi-sop.ts` the procedures as first set up. A sentence without Hindi is shown in English.

- `tests/trade-hindi.test.mjs` reads the migrations and the screens, and fails when a new sentence has no Hindi.
- A field that a person may have typed is translated only when it is one of the system's own long sentences. Task titles and notes are never touched.
- A tax invoice, credit note or challan printed in Hindi keeps its English title beside the Hindi one.
