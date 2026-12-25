# Parity matrix

What the earlier Om Udyog system did, and where it is now. Every dealer gets the same system. What was not carried over is listed under [Not carried over](#not-carried-over). The source was its local working folder, which is newer than its GitHub copy: the AI proforma engine is only in the folder.

**Status words**

- **Tested**: implemented, with automated tests on a replayed database, and in most cases a browser check.
- **Awaiting validation**: implemented, but it needs a live service, real data or a person's acceptance.
- **Partial**: the main use works; the named part does not exist yet.
- **Not built**: absent.

Tests: `OU-S` stock, `OU-C` commercial, `OU-M`, `OU-A`, `OU-R`, `OU-I`, `OU-X` supply and control, `OU-D` dealers, `OU-U` unit, `B` browser check, `P` real PostgreSQL race check, `OU-Q` floor, `OU-E` night and late work, `OU-Y` search and availability, `OU-J` messages and phone alerts, `OU-O` combined reports, `OU-AE` minimum per length and counts by category, `OU-AF` the everyday helpers below, `OU-H` Hindi.

## Features of the earlier system

| Earlier feature | In ExtrusionOS | Data it uses | Conflict and how it was settled | Status | Tests |
|---|---|---|---|---|---|
| Profile catalogue | Products, built on the shared profile master | `trade_products`, `aluminium_profiles` | Two weight masters: the shared one wins; a unit weight can override it | Tested | OU-U, B |
| Section aliases (OU-2045, 2045) | Other names on a product, added and removed by managers; the prefix is ignored in searches | `trade_product_aliases` | None | Tested | OU-A01 |
| Profile photos and drawings | From the shared profile master | `aluminium_profiles` | One master | Tested | Existing |
| Profile CSV import | Sections are added from the shared master, one or many at a time | `trade_products` | Importing would create a second master | Replaced; accessories are imported from Excel or CSV (OU-T06, U20) | B |
| Factory dispatch note, bundle QR, master QR | Omalco's own Dispatch; the dealer sees each one with vehicle, papers and bundles | `dispatches`, `trade_supply_orders` | One dispatch system, not two | Tested | OU-L01 to L09, B |
| Receiving, bundle by bundle, with discrepancies | Goods receipts, Incoming from Omalco | `trade_docs`, `trade_lots` | None | Tested | OU-S01 to S03, B |
| Receive the whole load in one step | One button on the receipt, after a confirmation that every bundle was counted. A line with a difference is entered first; the button then takes the rest | `trade_docs` | The checklist and the approval rules stay. Weights are calculated, not claimed as weighed. A dealer that enforces the line check does not get the button | Tested | OU-T01, T02, T03, B |
| Disputes, answers, promised material or credit | Disputes; Omalco staff answer without a role at the dealer | `trade_docs` | Omalco has no login there before; now it does | Tested | OU-M05 |
| Rack map, slots, capacity and rules | Racks and bins | `trade_locations` | None | Tested | OU-S05, B |
| Put-away by scan, with suggested racks; many bundles at once; move on the rack map; undo | Put on racks: ten waiting bundles, each with a planned place, put away with one button. Bundle page: suggested racks or scan the rack. Racks and bins: choose a bundle and tap or drag it to a bin. "Put it back" after each move | `trade_locations`, `trade_lots` | Undo is a second move, so the ledger keeps both | Tested | OU-S05, AF1, AF2, B, P |
| Movement ledger: every stock change, the weight left in the bundle and of the product at the site, types, take back an issue, PDF for any period, type and warehouse | Movement ledger, with the same columns and the same PDF sections; Hindi added | `trade_movements` | Damage, holds, cutting and returns to a supplier have names of their own. Holding stock for an order is not a line, because no stock changes. Accessories show their count, as they have no weight | Tested | OU-G01 to G04, U26, U27, B |
| Stock by bundle in pieces and kg, full history | Stock register, Bundles, bundle page | `trade_lots`, `trade_movements` | None | Tested | OU-R01, B |
| Split and damaged pieces | Split, join, damage, hold, scrap, release | `trade_lot_links` | None | Tested | OU-S04, S08, B |
| (new) A code for every piece | Bundle page, Pieces: give codes, print a range of labels, name the pieces that left, put a returned piece back; the counter and the scan page know the pieces | `trade_pieces` | The quantity of the bundle stays the stock figure; a coded piece that left without being named is shown as "check" | Tested | OU-AJ1 to AJ6, B, P |
| (new) Quotation revisions with new prices | Make a new revision, with a reason; the number stays, with -R1, -R2; the earlier one ends | `trade_docs` | Nothing accepted can be revised | Tested | OU-AG1 to AG4, B |
| (new) Debit note to a customer | On a bill, Raise this bill with a debit note; another person approves | `trade_docs`, `trade_approvals` | A bill with a debit note cannot be cancelled before it | Tested | OU-AH1 to AH3, B, P |
| Labels and reprints | Four label sizes, reprint reason, replacement code | `trade_qr_tokens` | Old labels keep working after migration | Tested | OU-S04, OU-I01, B |
| Counter sale with automatic bundle choice | Counter sale: open bundles first, then oldest | `trade_docs` | Prices, GST and payment are new | Tested | OU-C01, B, P |
| Sell by pieces, weight or bundle | Also running feet, metres and tonnes | Same | None | Tested | OU-C01, C03 |
| Repeat a customer's last sale | Repeat the last bill, at today's price | Same | None | Tested | B |
| Reverse an invoice | Cancel, after another person approves | Same | One person could reverse alone before | Tested | OU-C12 |
| Customers | The dealer's own customers with a ledger, a statement of account for any period and a receipt for every payment, as PDF and Excel | `trade_customers`, `trade_customer_terms`, `trade_payments` | Kept apart from Omalco's customers | Tested | OU-C08, F01, F02, U23, B |
| Orders, reservation, pick, stage, collect | Sales orders and picking list | `trade_reservations` | None | Tested | OU-C09, C10, B, P |
| Stock issue | Issue without a sale; scrap to the foundry | `trade_docs` | None | Tested | OU-S07, S13, B |
| Customer returns with inspection | Returns, inspection, credit note, refund | Same | Always starts in quarantine | Tested | OU-C11, B |
| Transfers, arrival check, shortages | Stock transfers | Same | Approval is new | Tested | OU-S06, B |
| Factory returns from Mundka | Supplier return, only from a site allowed to | Same | None | Tested | OU-M04 |
| Suggested refill transfers | Minimum per site and refill advice | `trade_site_levels` | A site below its own minimum is never offered as the source | Tested | OU-X02, B |
| Minimum for one length of a section | On the product page, for each site, in whole pieces; the refill advice then names the length | `trade_length_levels` | A length without its own minimum follows the section's minimum in kg | Tested | OU-AE1, AE2, AE4, B |
| Replenishment requests to the factory | Omalco requests: one Omalco order, with finished bundles reserved on it and the rest made | `orders`, `profile_stock_reservations` | Everything leaves through Dispatch; no side route by transfer | Tested | OU-L04, M03, B |
| Stock counts | By rack, product, category, random or everything. In a count that shows the system quantity, the rest can be recorded as seen and right | `trade_docs` | "The rest" needs a statement that the bundles were seen, is recorded in that person's name with a note, and does not exist in a blind count or a recount | Tested | OU-S09, AE3, AE5, AE6, B, P |
| Scheduled blind counts | Count schedules, opened by the hourly check | `trade_count_plans` | None | Tested | OU-X01, B |
| Corrections to received goods | Correct the quantity, with approval | `trade_docs` | The Super Admin was the only approver | Tested | OU-S10, B |
| Approve several corrections together | Approvals: tick the stock corrections, one button; each gets its own answer | `trade_approvals` | Prices, credit and money are still decided one by one | Tested | B |
| Order again | On an order or a bill: the material is copied into a new order, at today's price | `trade_docs` | Nothing is reserved until it is confirmed | Tested | B |
| Unfinished entries are kept | Orders, quotations and counter sales stay on the device for 7 days, for that person and dealer; a warning before leaving | The device | Removed at sign-out | Tested | OU-AF4, AF5, B |
| Share a PDF | On every document: the share sheet of the phone; on a computer the file is saved and WhatsApp opens | None | The person chooses the recipient; the system sends nothing here | Tested; the share sheet awaits a real phone | B |
| Vehicle and driver of the last transfer | Filled in when a transfer of the same site is loaded; can be changed | `trade_docs` | None | Tested | B |
| Work list with claim and assign | Alerts: "I am on it", give an alert or a new task to a named person with a date, a "For me" list, a notice to that person | `trade_alerts` | Only managers give work, and only to people of that dealer and site | Tested | OU-T04, T05, B |
| Notifications | The existing notification centre | `notifications` | One inbox | Tested | OU-M07 |
| Evening owner summary | Sent once after 20:00 by the hourly check | `notifications` | The earlier system sent no email either | Awaiting validation | Sweep runs in tests; the 20:00 branch was not timed |
| 18 PDF reports | 64 reports and documents, PDF, Excel, CSV, print | `trade_report` | None | Tested | OU-R01, OU-U08, U09, B |
| Photos and papers | Photos and papers on every document and bundle | `trade_evidence`, private bucket | Files cannot be deleted | Awaiting validation on hosted storage | OU-X03, B |
| Files admin, retention, orphan report | Files: every photo and paper, the space used by site, files missing in the storage, uploads that no record names | `trade_evidence`, storage | ExtrusionOS policy: records are kept, so there is no deletion and no retention period | Tested; to be seen once on hosted storage | OU-T07, B |
| Users and roles per site | People and roles; the dealer's owner creates staff logins | `trade_staff`, `app_users` | Six roles became sixteen | Tested | OU-S11, C16, D07, B |
| Sites, settings, tolerances, opening stock | Module settings, receipts of kind Opening stock | `trade_units`, `trade_sites` | None | Tested | OU-S13, B |
| Archives | Every list has dates, search and pages; old data under Earlier system records | `trade_legacy_records` | None | Tested | OU-I01 |
| AI reads an enquiry, resolves it, makes a proforma | Enquiries, on a button; or by itself, see the last row of this table | `trade_messages`, `trade_ai_runs` | The model no longer receives a price list | Awaiting validation: no live model call was made | OU-A01, A02, OU-U |
| Price lists, rules, approvals | Price lists | `trade_price_rules` | None | Tested | OU-C03 to C06 |
| Send a proforma by WhatsApp | Leaves by itself with its PDF once approved, or on a button; also orders, bills, receipts and overdue reminders. The manual way stays | `trade_outbox`, `trade_message_rules` | Needs an approved template, a rule the dealer switched on and the customer's recorded consent | Tested against a stand-in for WhatsApp; awaiting validation on a real number | OU-V03, V04, V05, W01, B |
| Send a proforma by email | Sends the approved PDF | Existing email service | None | Awaiting validation: no email was sent | |
| Messages become enquiries: WhatsApp and email, with attachments and their text | A message to the dealer's own number or address becomes an enquiry of that dealer. Text files, lists, Excel sheets and PDFs made by a computer are read; a photo, scan or voice note waits for a person, unless a reading service is set up | `trade_channels`, `trade_messages`, `trade_message_files` | The number or address decides the dealer, never the text. At most 200 messages a day from one contact, 15 MB a file | Tested against stand-ins; awaits a real number and address | OU-AA, OU-AB, B, P |
| Conversation inbox | Customer messages: everything in and out with its state, answer, send an approved paper, take over, give back, link the customer | `trade_conversations`, `trade_outbox` | WhatsApp's 24 hours and STOP are held by the database. A message whose delivery is not certain is never sent again by itself | Tested | OU-AA, B, P |
| AI sales working by itself: reads, asks, makes and sends the proforma, reminds, makes the order after a clear yes | AI sales: trial, supervised or autonomous; three switches; emergency stop; every step on record | `trade_ai_sales`, `trade_ai_steps`, `trade_jobs` | Off at first. Prices, tax, business details and bank accounts come from the dealer's records. Texts to customers are fixed wording, not written by the model. A yes with a condition goes to a person | Tested against stand-ins; no live model call and no real message was made | OU-AC, OU-AD, B, P |
| Figures of the AI and the length used when a customer names none | AI sales: today, waiting for the customer, for a price, for a person or a decision; sent and delivered; how many needed a person. Module settings: "Length when a customer names none" | `trade_conversations`, `trade_outbox`, `trade_units` | Empty at first: the customer is asked | Tested | OU-AC16, B |
| Camera scanner | On every scan box; USB and Bluetooth scanners type into it | | None | Awaiting validation on a real phone | |
| Scan station modes (sell, send) | The scan page looks a code up, or collects bundles for one bill or one transfer | | The next page reads every bundle again | Tested | B |
| Hindi and English | Every screen, refusal, alert, approval and procedure of the dealer system, its printed documents and its report files; a switch at the top | | What a person typed is never translated. Papers sent to a customer, bundle labels and Omalco's own pages and papers are English. The wording needs a reader who works in Hindi | Tested for completeness | OU-H01 to H07, U21, U22, B |
| Installable phone app | ExtrusionOS as a whole | | One app | Existing | |
| Offline-tolerant submits | A repeated tap or retry never posts twice; counter sales, rack moves, counts, picking and delivery checks made with no signal are kept and sent later | `trade_requests`, `trade_offline_slips` | Other entries wait for the connection | Tested | OU-C01, V07, V08, B, P |
| Quick PIN switch on a shared phone | A PIN page on computers the dealer registers; the screen locks when unused | `trade_devices`, `trade_pins` | Each person gets a full sign-in of their own, so the audit trail stays exact. Staff only | Tested | OU-V02, W04, B |
| Global search | The top bar finds dealer documents, bundles, products and customers, within the person's rights; every list has its own search | | | Tested | OU-V06, B |
| Rack audit | Audit a rack: found, misplaced and unknown bundles while scanning; the missing ones are named when it is saved | `trade_rack_audits` | An audit never changes stock. "Move here" is an ordinary move. Each missing bundle becomes one task for the store manager; finding it closes the task | Tested | OU-Q01 to Q04, B, P |
| Rule "scan every bundle that leaves" | A setting of the dealer, off at first. A sale, delivery, issue and transfer then need the label of each bundle; loading and unloading are done by scanning | `trade_doc_lines`, `trade_units` | Sales kept on a device without a signal are checked when they are sent | Tested | OU-Q05 to Q09, B, P |
| Report a problem from the floor, with a photo | Report a problem, from the menu, a bundle or a document | `trade_problems`, `trade_evidence` | A report never changes stock. Anybody at the site may report; the store manager closes it with what was done | Tested | OU-Q10, Q11, B |
| "Worth a look" | Checks by the system: four patterns with their evidence, closed with a note | `trade_flags` | Raised once for each case, seen by the dealer's owner and Omalco. It never acts by itself | Tested | OU-E03 to E05, B, P |
| Nightly stock check with an alert | The same page: every night at 02:00, each run kept; the owner is told only of differences | `trade_stock_checks` | None | Tested | OU-E01, E02, E11, B, P |
| Late work each morning | Late work: transfers, receipts, Omalco dispatches, bundles without a rack, disputes and orders past their limits; at 09:00 to the managers of the site | `trade_alerts`, `notifications` | The limits are set by the dealer. The expected arrival of a transfer can be changed | Tested | OU-E06 to E10, B, P |
| "Do we have it, where, and by when" | Do we have it?: free, reserved, held and on its way at every site, and the day a quantity can be there | `trade_lots`, `trade_docs`, `trade_supply_orders` | Staff of one site see totals of the other sites, without bundles, costs or customers | Tested | OU-Y05 to Y07, Y20 to Y22, B |
| Search that forgives; recently used items first | Every product search: spaces, other names, one wrong digit. The last 10 products, customers and sale lines come first | `trade_product_aliases`, `trade_recent_items` | A near match is marked and is never picked by itself | Tested | OU-Y01 to Y04, B |
| Floor mode; sound, vibration and warnings | Floor mode: large buttons for the person's own jobs with what waits; sound and vibration after each scan; a warning at an unlikely weight, length or rate | | "Always open this page" and the sound belong to the device | Tested; sound, vibration and camera await a real phone | OU-Y08, Y23, B |
| Tell the customer that the order is ready | On a picked order: WhatsApp with one tap, or "I told them". A dealer with its automatic messages on can send it by itself | `trade_docs`, `trade_outbox` | The order keeps who told the customer, how and when. A changed order asks again. No price is in the text | Tested; sending by itself awaits a WhatsApp number | OU-J01 to J03, B, P |
| Phone notifications for warehouse staff | Alerts on this phone: each person turns them on for each device | `web_push_subscriptions`, `notification_deliveries` | The phone shows what kind of work and which site, never a figure or a customer. Quiet from 21:00 to 07:00 except for urgent work. Removed at sign-out and when a person leaves | Tested; real phones and push keys awaited | OU-J04 to J08, B, P |
| PDFs: daily report and pack, weekly report, management dashboard and pack, bundle history, receiving accuracy, rack use, corrections, stock on a past date; Monday notice | Combined reports, on screen and as PDF, in both languages. Compared one by one in [COMBINED_REPORTS.md](COMBINED_REPORTS.md) | The shared reporting figures and `trade_movements` | None | Tested | OU-O01 to O14, B |

## Not carried over

Left out on purpose: a CSV import of sections, a separate factory dispatch, the deletion of files, and open sign-up.

## Asked for in the brief and new

| Requirement | Where | Status |
|---|---|---|
| Dealer, legal entity and site levels | Dealers, Module settings | Tested |
| Work without a connection: counter sale, scan, rack move, count, picking, delivery check | Work offline | Tested (OU-V07, V08, W02, W05, B) |
| A dealer's owner resets staff passwords | Module settings, Logins and passwords | Tested (OU-V01, B) |
| Add, close, reopen and delete dealers | Dealers | Tested (OU-D01, D05, D06, B) |
| No dealer sees another, or Omalco's own records | Everywhere | Tested (OU-D02, D03, D04, D09, D10, D11, L01, L02, B) |
| Accessories with their own units | Products | Tested |
| Kerf, remnants and cut reversal | Cutting | Tested |
| GST by product and place of supply, no assumed 18 % | Pricing in the database | Tested |
| Supplier ledger: bills, payments, credits, balance brought forward, goods still without a bill | Suppliers, Ledger, bills and payments | Tested (OU-F03, F04, U23, B) |
| Credit limits, part payments, money on account | Customers and ledger | Tested |
| Purchase requisition, supplier quotations, purchase order | Procurement | Tested |
| Accounting entries for export | Accounting entries | Tested; ledger names await the accountant |
| End-of-day closing with reopening by approval | End-of-day closing | Tested |
| Four dashboards from live data, each figure a link | Dashboards | Tested |
| 26 procedures that stop the work, 24 alerts, 16 roles | [CONTROLS.md](CONTROLS.md) | Tested |
| Trace from melt to sale | Bundle page | Tested on synthetic heats |
