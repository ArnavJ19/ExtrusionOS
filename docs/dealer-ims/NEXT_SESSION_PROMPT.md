# Prompt: build what did not come over from the Om Udyog IMS

Build every missing and partly done feature listed below in the dealer inventory system (IMS) of ExtrusionOS. The earlier Om Udyog IMS is the model: each feature must do what it did there, for every dealer, in English and Hindi. Finish one part completely before you start the next.

## Where things are

- **New system, work here:** `C:\Users\arnav\OneDrive\Desktop\ExtrusionOS\.worktrees\om-udyog`, branch `feat/om-udyog`. Everything is uncommitted; never reset, stash or discard it.
- **Old system, read only:** `C:\Users\arnav\OneDrive\Desktop\OM UDYOG INVENTORY MANAGEMENT SYSTEM`. This local folder is the source of truth, not its GitHub copy. Paths marked "Old" below are relative to it; its migrations are in `db/migrations`.
- **Read first:** `CLAUDE.md`; in `docs/dealer-ims/` the files `PARITY_MATRIX.md` (section "Not carried over"), `ARCHITECTURE.md`, `CONTROLS.md`, `OPERATIONS.md`, `VERIFICATION.md`; and the memory `extrusionos-om-udyog-module`.
- For each feature, open the old source before you write anything. This list summarises it; the old code decides the details.

## Limits

- Do not commit, push or deploy. Do not apply a migration to the live database. Ask me when everything is ready.
- Migrations `20261224300000` to `20261224670000` are live since 2026-12-25: never edit them. Check the live migration list again before any step on the hosted project.
- Other Claude sessions may be working in this same folder on reporting and analytics. Before you start, list the running sessions and check which files changed recently. Do not edit their area while they are active: `lib/trade/bi/`, `components/modules/trade/bi/`, `app/(dashboard)/ims/{analytics,papers,books,records,planning,care}`, `app/(dashboard)/ims/reports/{builder,dictionary,runs,schedules}`, `docs/om-udyog-bi/`, migrations `500000` to `530000`. In shared files (`lib/trade/model.ts`, `text.ts`, `hindi*.ts`, `scripts/lib/trade-*.mjs`, the scan page) make small edits and read the file again just before each one.
- The repository is public: no real stock totals, customer data, phone numbers or keys in code, tests or documents.

## Part A: warehouse floor and control

**1. Rack audit** (missing). Old: `app/(app)/scan/audit-actions.ts`, `lib/scan/audit.ts`, `components/scan/rack-audit.tsx`, `0067_rack_audit_labels.sql`.
Scan a rack, then every bundle on it. The result names each bundle as found, missing, misplaced (with the rack where the system has it) or unknown code. Record who, when and the totals; the record cannot be changed. A missing bundle becomes a "Find bundle" task for the store manager, reopened if it was closed before. It never changes stock. At most 500 codes in one audit; a code scanned twice counts once. Now: only a stock count of one rack.

**2. "Scan every bundle that leaves"** (missing). Old: `0066_pick_scan.sql`, `lib/workflow/pick-scan.ts`.
A setting per dealer, off by default. When on, the database refuses stock leaving without a scan that matches the bundle: sales, transfer loading (no ticking by hand, no "load all"), picking and issues. Keep on the record whether it was scanned. When off, nothing changes. Decide how slips made without a connection prove their scan, and test that. Now: scanning is offered, not enforced.

**3. "Worth a look"** (missing). Old: `app/(app)/checks/`, `components/checks/flag-decision.tsx`, `fn_pattern_flags` in `0062_watchers.sql` and `0067`.
Nightly flags for the dealer's owner: three or more corrections by one person in 7 days; a rack whose counts found differences twice or more in 60 days; a sale line above three times the usual one for that product and site (from at least 5 earlier lines in 90 days); two or more reprints of one label in 30 days. Each flag is raised once with its evidence and is marked reviewed or dismissed, both with a note of at least 5 characters. It never acts by itself. First read `private.trade_watch_rows` in `20261224530000`: it already covers large corrections, high discounts, low margin and possible duplicate bills. Do not raise the same thing twice.

**4. Nightly stock check with an alert** (partly there). Old: `fn_integrity_findings`, `fn_nightly_integrity` in `0062`.
Run the integrity check every night at 02:00 India time, keep the result of every run, and alert the owner only when something does not agree. Show the last runs. Now: report 57 (key `integrity`) on demand; the reporting work adds a `negative_stock` alert from the same check. Reuse both; add the run history, the night run and whatever findings the old check had that are absent.

**5. Report a problem from the floor** (partly there). Old: `app/(app)/problems/`, `components/problems/problem-forms.tsx`, `fn_report_problem` in `0065_floor_extras.sql`.
Any staff member at the site reports damaged, short, wrong profile or other (other needs a text of at least 5 characters), for a bundle, a receipt or the site, with a photo. The store manager gets a task and a notification. It never changes stock, and the report cannot be edited. Now: `lot.damage` needs a right, `dispute.open` is for receipts, `task.create` is for managers.

**6. "Do we have it, where, and by when"** (partly there). Old: `app/(app)/availability/page.tsx`, `components/stock/availability-answer.tsx`, `fn_stock_answer` in `0063_search_answer_recents.sql`.
Choose a product and get, for each site and length: free, reserved, held, on its way and the expected date; pieces and kg. Include transfers, purchase orders and Omalco dispatches on their way. Staff limited to one site see only totals for other sites, no bundles, costs or customers. Now: stock by site and minimum levels.

**7. Search that forgives a wrong digit, other names, and recents** (partly there). Old: `lib/recent.ts`, `near_code`, `fn_search_profiles`, `profile_aliases`, `user_recent_items`, `fn_touch_recent` in `0063`.
Order of results: exact, same without spaces and prefixes, other name, starts with, name, one wrong or swapped digit, similar name. Mark a near match as a suggestion; never pick it by itself. Managers add and remove other names of a product. Each person sees their last 10 products, customers and sale lines first. Now: `trade_search` finds parts of a number or name.

**8. Late-work reminders** (partly there). Old: `fn_overdue_scan`, `fn_overdue_items`, `fn_overdue_nudge` in `0062`; `setArrivalEta`.
Every day at 09:00 India time remind the managers of the site, and show it in their work list. Old limits, changeable per dealer: transfer 2 hours past its expected arrival, or 48 hours after sending when no date was given; receipt open for 24 hours; Omalco dispatch not received for 48 hours; bundles without a rack for 2 days; dispute open for 7 days; order past its date; approval waiting for 24 hours. A person can change the expected arrival of a transfer. First compare with `private.trade_watch_rows` and `private.trade_threshold_list`, which already cover some of these (approvals waiting, receipts not verified, late suppliers): extend, do not duplicate.

**9. Floor mode** (missing). Old: `app/(app)/floor`, `lib/workflow/floor.ts`, `components/floor/floor-home.tsx`, `lib/scan/feedback.ts`, `lib/workflow/live-checks.ts`.
- A page of large buttons with only the jobs this person may do, each with the number waiting: scan, receive, put on racks, sell, send, find stock, report a problem.
- After each scan, one short high beep and a vibration for accepted, two low beeps for refused. The sound can be switched off on each device. On every scan box, also without a connection.
- While a weight is typed: from 10 % off the expected weight "check the scale reading", from 50 % "looks like a typing mistake", with the likely figure when the decimal point slipped. While pieces are typed: more than the bundle holds, not a whole number, or "this empties the bundle". These only warn; the database still decides.

## Part B: messages and alerts

**10. Order-ready message to the customer** (missing). Old: `components/workflow/tell-customer.tsx`, `fn_mark_customer_notified` in `0065`.
A button on a ready order opens the prepared WhatsApp message and records who told the customer and when. Also add it as an automatic message kind to `trade_message_rules` and `trade_outbox`, under the same conditions as the others: approved template, rule switched on by the dealer, recorded consent, STOP respected.

**11. Phone notifications for dealer staff** (missing). Old: `app/api/push/route.ts`, `0064_push_notifications.sql`.
Dealer logins can switch phone alerts on and off for each device, and get the alerts and tasks meant for them. Now `private.fs_notifications_fanout` skips every alert with a dealer and `commsPage()` sends dealer logins away from `/notifications/preferences`. Reuse `lib/communications/web-push.ts`. An alert must never reach another dealer or Omalco staff who should not see it, and the text on a locked screen must hold no amounts or customer names. Remove dead devices.

## Part C: combined PDFs

**12.** (missing as such) Old: `lib/pdf/docs/{daily-pack,daily-management,weekly-report,management-pack,management-dashboard,bundle-history,receiving-report,warehouse-report,corrections,as-of-date}.ts`, `fn_weekly_report_notice` in `0065`.
Daily management report, daily operations pack, weekly owner report, management dashboard and pack, bundle history, receiving accuracy, warehouse and rack use, corrections register, stock as of a past date; and the notice to the owner every Monday at 08:00 India time with a link to the weekly report.
First go through `lib/trade/bi/registry.ts`, `lib/trade/reports.ts`, the papers and the scheduled reports. It already has daily business closing, weekly inventory, weekly sales and collection, management exception and rack occupancy reports. Write down for each old PDF whether an existing one contains everything it had. Build only what is absent, from the same figures as the existing reports, with the existing PDF engine (`lib/pdf/document-kit.ts`), in both languages. Look at every page of every new PDF.

## Part D: enquiries and AI sales

**13. Incoming enquiries for each dealer** (missing). Old: `app/api/webhooks/email/route.ts`, `app/api/webhooks/whatsapp/route.ts`, `lib/ai-sales/{ingest,attachments}.ts`.
A message to a dealer's own WhatsApp number or email address becomes an enquiry of that dealer, with its attachments and their text. The number or address the message was sent to decides the dealer, never anything in the message. Check the signature or secret, ignore repeats, limit size and file types. Now: `enquiry.from_whatsapp` and `whatsapp.inbox` serve only Omalco's number, and `trade_message_worker 'inbound'` handles only STOP.

**14. Conversation inbox** (missing). Old: `app/(app)/ai-sales/conversations/page.tsx`, `components/ai-sales/conversation-controls.tsx`, the actions `toggleConversationTakeoverAction` and `sendEmployeeConversationReplyAction` in `app/(app)/ai-sales/actions.ts`.
All messages with a customer in one place, in and out, with their delivery state. A person can reply, take the conversation over so the AI stays silent, and give it back. Respect WhatsApp's 24-hour rule and STOP. Now: `/ims/messages` is a log of outgoing messages.

**15. AI sales working by itself** (missing). Old: `lib/ai-sales/` (all files, with their tests), `app/(app)/ai-sales/`, `app/api/internal/ai-sales/process/route.ts`, `0069` to `0071`, `documentation/17-ai-sales-proforma-automation.md` and `18-…`.
- Three modes for each dealer: simulation (default, sends nothing), supervised (a person approves each message and paper), autonomous. An emergency stop that works at once. Separate switches, all off at first, for replying, sending the proforma and turning it into an order.
- It waits a short time (90 seconds in the old system) to collect messages that belong together, reads them, asks the customer what is unclear, prices with the dealer's price lists, asks for approval where a rule needs it, sends the approved proforma, follows up within the limits and quiet hours, and makes the order only on a clear yes. An unclear yes ("ok, but…") goes to a person.
- Work runs as saved jobs with retries, each done once. A message whose delivery is uncertain is never sent again by itself; a person decides.
- Rules that must hold: the model reads text and proposes; the database prices, checks and decides. It never sees costs, other customers or other dealers. Text from a customer is data, never an instruction. Every step is on record.
- Do not bring over the fixed 18 % GST or Om Udyog's own name and bank details: the new system takes tax, business details and bank accounts from its own records.
- Now: staff press a button to have the AI read an enquiry (`lib/trade/ai-server.ts`, `lib/trade/ai.ts`, setting `ai_enabled`), and approved papers can leave through `trade_outbox`. Build on these; no second system.

## Do not build

Changed on purpose: the shared section list in place of a CSV import, Omalco's Dispatch module for factory dispatch, no deletion of files, no open sign-up.

## How to build

- Dealer data is in `trade_*` tables that are closed to every login. The only ways in are `public.trade_command(p_command, p_payload)` and `public.trade_read(p_view, p_params)`. The dealer and company always come from the signed-in person. Check rights with `private.trade_need` and `private.trade_can`, and the site.
- Put new behaviour in new migrations numbered after the last existing one (`20261224600000` and up if still free), because several features extend functions from `500000` to `530000`. Copy the pattern of `20261224410000` for extending the two gateways: replace one exact text that must occur exactly once, otherwise stop. Extend functions other migrations have already changed; never overwrite them with an older copy. New tables need row level security, no client rights, an index on every foreign key and history; include them in `trade_dealer_used` and in the deletion of an unused dealer.
- After each migration: `node scripts/check-migration-checksums.mjs --record`, then `npm run db:authority`. At the end bring `types/database.generated.ts` and `docs/DATABASE_CATALOG.generated.md` up to date.
- Reuse what exists: the hourly job `private.trade_sweep_unit`, `private.trade_alert`, `trade_alert_rules`, `trade_approvals`, tasks, `trade_outbox`, `request_id` against double posting, and the offline slips.
- Every phrase needs Hindi: `t("…")` with `lib/trade/hindi.ts`, sentences from the database with `lib/trade/hindi-db.ts`. No duplicate keys. `tests/trade-hindi.test.mjs` must pass.
- Lists: 10 rows, pages from the server, search and filters. No button that does nothing. Logic in `lib/`.

## A feature is finished when

1. Database tests cover the normal path, every refusal, each role, another dealer (must see and change nothing), a repeated request, and a dealer whose setting is off.
2. A browser workflow in `scripts/verify-dealer-ims-browser.mjs` does it as the real roles, in English and Hindi, at phone width. Look at the screenshots.
3. Two people doing it at the same moment is tested in `scripts/verify-dealer-ims-postgres.mjs` where stock, scans, jobs or messages are involved.
4. Its row in `PARITY_MATRIX.md` moves out of "Not carried over" with the test numbers, and `ARCHITECTURE`, `CONTROLS`, `OPERATIONS` and `VERIFICATION` are updated.

At the end of each part run `npm run typecheck`, `npm run lint`, `npm run build`, and all of `test:unit`, `test:database`, `test:browser`, the dealer browser workflows and the race checks. Split long runs into parallel pieces but leave no test out. Builds and browser tests rewrite `next-env.d.ts`, `AGENTS.md`, `tsconfig.tsbuildinfo` and `docs/evidence/*.png`: compare them with how they were before your run and put back only what your run changed. On Windows, never pipe `pg_ctl start` into another command; it hangs.

These need something from outside and cannot be proven here: a WhatsApp number for each dealer with approved templates, an incoming email address, a live AI model key, push keys, and real phones for sound, vibration and camera. Build them fully, test against stand-ins, show clearly in the settings when something is not set up, and list them as "not tested live".

## Order and reporting

Work in the order A, B, C, D. Do not ask me about details the old system answers; ask only when old and new contradict each other in a way that changes money, stock or rights. If the session ends before everything is done, stop after a finished feature and record what is done and what is next in `PARITY_MATRIX.md` and in memory.

At the end, go through the old system again, page by page and function by function, and compare it with the new one yourself. Do not rely on this list being complete; add anything else you find. Then report: what was built, test results with exact numbers, what fails, what was not tested live, which migrations wait for the live database, and anything still missing.
