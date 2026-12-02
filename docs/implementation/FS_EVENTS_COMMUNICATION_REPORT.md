# Report — FS workstream "Events and communication" (FS-13, FS-36, FS-48, FS-78, FS-86, FS-127)

Date: 2026-11-28 · Branch: `feat/fs-shop-floor-safety` · Follows `FS_EVENTS_COMMUNICATION_HANDOVER.md`

*"Business changes that reach the right person through tasks, live boards, and messages."* Every item is built, wired
into the app and tested end to end on a replayed copy of the full migration chain, then applied to the hosted database
(AlExMS) on 2026-11-28 and committed.

**Hosted apply (2026-11-28):** 11 parts, ledger `20261128155318` … `20261128155732` (`fs_events_communication_part01`–`part11`).
Verified against a reference built from the repo file: all 37 functions (body, security definer, search path, arguments), 22 table
column sets, RLS on every table, 13 triggers, 4 policies and the private `report-exports` bucket match exactly. pg_cron job `fs-comms-tick`
active every 2 minutes; one tick ran cleanly. Security advisors: only the expected notices for this design (gateway-only tables with RLS and
no policy; `fs_comms` callable by signed-in users like the other gateways).

## 1. What changed, per item

| FS | Built | Where to see it |
|---|---|---|
| FS-13 event backbone | `domain_events` outbox written by triggers in the same transaction as the business change (13 event types: order confirmed, quotation sent, approval requested, job completed, inspection failed, machine breakdown, truck gated out, invoice issued, payment received, invoice overdue, die due for nitriding, die ready, owner brief ready). One delivery per subscriber (tasks, notifications, WhatsApp, press schedule, analytics), delivered by `private.fs_comms_tick()` every 2 minutes (pg_cron). Idempotent subscribers, back-off 1/2/4/8 min, failed after 5 tries, Retry for owners; an event that cannot be written never blocks the business write and is shown. | `/events`, `/events/database`, `/events/[id]` |
| FS-36 live screens | Already present; the five new tables are in the Realtime publication and `LIVE_TABLES`, and every new screen refreshes live. | all new screens |
| FS-48 WhatsApp Business | Meta Cloud API client (no new dependency), 10 message types each linked to a template and switchable, customer opt-in with "how they agreed", STOP/START, replies landing on the customer record and alerting sales, approval buttons (one-time token bound to the approver's phone, decided through the existing approval inbox as that approver), every message logged with sent/delivered/read from the signed webhook. | `/communications/business` (+ `/outbox`, `/inbox`), customer page WhatsApp panel, `/api/whatsapp/webhook` |
| FS-78 scheduled reports | Any database list + saved view sent daily/weekly/monthly as Excel by email (attached) or WhatsApp (7-day signed link). Rows are read **as each recipient at send time**, so a role change stops it. "Export to Excel" and "Schedule this view" on every database page. Dependency-free `.xlsx` writer (INR `#,##0.00`, kg `#,##0.000`, IST dates, bold frozen filterable header). | `/reports/scheduled`, database pages, `/api/exports/database` |
| FS-86 levels | Every new notification gets act now / today / FYI (from severity unless set). Per-person channels per level within role-required channels, quiet hours (act-now can bypass per role), daily digest hour, email/WhatsApp opt-in. Unacknowledged act-now escalates supervisor → manager (30/60 min, configurable). "I'm on it" acknowledges. Monthly review: open rate per type, digest-only or off. | `/notifications` (badges + "I'm on it"), `/notifications/preferences`, `/notifications/review` |
| FS-127 real channels | Fan-out of each notification into `notification_deliveries` per person and channel; server delivery runner sends push (Web Push with VAPID + aes128gcm, no dependency), email (existing Resend/webhook, now with attachments) and WhatsApp, recording each result. Only configured channels are claimed; stale items expire (24 h alerts, 48 h messages/reports) instead of going out late. | `/notifications/deliveries`, `/api/cron/deliver`, "Deliver now" |

## 2. Fixes made while finishing (found by the new tests and screenshots)

1. Follow-up tasks used the task-rule engine's `trigger_*` columns, which a check constraint ties to a rule → every task insert failed. Now a new `tasks.domain_event_id` link; the re-plan task is attached to the press (one open re-plan per press).
2. The dispatch-notice status link had no `created_by` (required) → the WhatsApp subscriber always failed. Now the person who gated the truck out, or the owner.
3. WhatsApp webhook: a `SELECT … INTO` that found no employee overwrote the company with null, filing replies under the wrong company. Fixed with separate variables; tested.
4. **Security:** staff could already insert/update `outbound_messages` directly (older tenant policy). With a sender in place that would let anyone queue or re-address a WhatsApp message. New guard trigger: only the system writes system messages; the manual log still works; the worker claims only system-queued rows. Button tokens are removed from the stored payload once sent.
5. Approval routing inside the worker had no session, so a configured authority matrix would have been ignored; now each approver is checked as themselves.
6. The same breakdown alerted the managers twice (event + order exception register). The "already told" check now recognises the exception register's alert for the same record.
7. The logged message body showed `{{app_url}}` instead of the link sent; the worker now records the resolved link.
8. Phone width: long tracking links overflowed the customer panel by 260 px; message text now wraps.
10. Messages that could not leave (no provider, delivery not running) now expire with a reason instead of going out a day or more late.
9. The notifications inbox falls back to its old query if the migration is not applied yet (so deploying the app first does not break it).

## 3. Files

**Created** — `supabase/migrations/20261129100000_fs_events_communication.sql`; `lib/comms/commands.ts`, `lib/comms/page-access.ts`, `lib/comms/report-modules.ts`;
`lib/exports/xlsx.ts`, `lib/exports/database-export.ts`, `lib/exports/exportable-modules.ts`; `lib/communications/whatsapp-cloud.ts`, `web-push.ts`, `delivery.ts`, `delivery-server.ts`;
`lib/actions/comms.ts`; `app/api/cron/deliver/route.ts`, `app/api/whatsapp/webhook/route.ts`, `app/api/exports/database/route.ts`;
`app/(dashboard)/events/{page,database/page,[id]/page}.tsx`, `notifications/{preferences,review,deliveries}/page.tsx`, `communications/business/{page,outbox/page,inbox/page}.tsx`, `reports/scheduled/{page,new/page,[id]/page}.tsx`;
`components/modules/comms/{kit,ack,events,notify,whatsapp,reports}.tsx`; `tests/fs-events-communication.test.mjs`, `tests/fs-events-communication-sql.test.mjs`;
`scripts/lib/fs-events-communication-browser-fixture.mjs`, `scripts/lib/fs-events-communication-seed.mjs`, `scripts/fs-events-communication-preview.mjs`, `scripts/fs-events-communication-capture.mjs`; `docs/evidence/FS_EVENTS_COMMUNICATION/*`.

**Modified** — `lib/actions/notifications.ts` (acknowledge action), `lib/actions/autopilot.ts` (fs_comms registered — shared with shop-floor work, stage hunks), `lib/communications/email.ts` (attachments), `lib/realtime/live.ts` (shared, stage hunks),
`lib/auth/route-permissions.ts` (shared, stage hunks), `lib/navigation/app-destinations.ts` (shared, stage hunks), `components/layout/nav-link.tsx`, `components/modules/notifications-client.tsx`,
`components/modules/operations/module-database-client.tsx`, `app/(dashboard)/notifications/page.tsx`, `app/(dashboard)/customers/[id]/page.tsx`, `app/(dashboard)/communications/whatsapp/page.tsx`,
`public/sw.js`, `.env.example`, `vercel.json`, `.claude/launch.json`, `tests/fs-phase4.test.mjs`, `tests/nov-batch9.test.mjs`, `scripts/lib/{operator,olo-phase4,olo-phase5}-browser-fixture.mjs` (stub for the acknowledge action).

## 4. Database and security

One additive migration (no drops of data; new tables, columns, functions, triggers, a private bucket, Realtime and a pg_cron job).
All new tables: RLS on, all privileges revoked; read policies only where a live screen needs them (`domain_events`, `domain_event_deliveries` for owner/admin/factory manager;
`notification_deliveries` own rows or owner/admin; `whatsapp_inbound_messages` for WhatsApp roles). People act only through `public.fs_comms` (company and actor from the session,
role groups per command); the server only through `public.fs_comms_worker` (service role only, refused for signed-in users). Exports run as the signed-in person; scheduled
report rows are read as the recipient. The webhook does nothing before the HMAC signature checks out. The service-role key is used only in the cron route, webhook and the
owner/admin "Deliver now" action.

## 5. Tests and checks

| Command | Result |
|---|---|
| `node --test tests/fs-events-communication-sql.test.mjs` (PGlite, full chain) | 22 / 22 pass |
| `node --test tests/fs-events-communication.test.mjs` | 14 / 14 pass |
| `npm run lint` | 0 errors (1 warning in the shop-floor workstream's `media-capture.tsx`) |
| `npm run typecheck` | pass |
| `npm test` (full suite, 4,009 tests) | 3,991 pass, 18 fail. 17 of the 18 fixed and re-run green: 2 were this suite mid-edit, 15 were older tests touched by this work (exact cron list in `fs-phase4.test.mjs`, the batch 9 migration-order list, and three browser fixtures that bundle the notifications inbox — "I'm on it" now lives in a light component and the fixtures stub its action). Remaining: AP-028 (`autopilot-batch2-sql.test.mjs`) — a calendar flake unrelated to this work: on a Saturday the proposed service date (next working day) equals the test's "today + 2", so "edit" is recorded as "accept". |
| `npm run build` | pass (all 15 new routes compiled) |
| `scripts/fs-events-communication-capture.mjs` | 28 screenshots, every check ok, no console errors, no sideways scroll at 390 px |

## 6. Screenshots (`docs/evidence/FS_EVENTS_COMMUNICATION/`)

01 event console (1280, and 390 as factory manager) · 02 breakdown event: task, alerts, re-plan, count · 03 event database filtered / failed deliveries ·
04 inbox act-now → "I'm on it" → acknowledged; escalation reaching the production manager (390) · 05 alert settings (role-required push locked; saved; 390) ·
06 notification review · 07 delivery outbox · 08 WhatsApp Business console (1280, 390) · 09 outbox delivered / dispatch notice read · 10 replies with the approval button decision ·
11 customer WhatsApp panel (1280, 390) · 12 scheduled reports, "Schedule this view", runs sent and skipped (sales cannot open invoices), WhatsApp schedule ·
13 the emailed Excel and the WhatsApp-link Excel opened from the generated files, and "Export to Excel" as accounts. `open-invoices-sample.xlsx` is a real generated file.

The capture uses the real components, the real gateway action against the replayed database, the real delivery runner and WhatsApp client (pointed at a local mock of
Meta's endpoint), and signed webhook calls through the real signature check and parser. Email and push are captured instead of sent.

## 7. Manual testing checklist (after the migration is applied)

- [ ] `/events` as owner: counts, subscriber switches, a breakdown shows a task, act-now alerts and a re-plan task.
- [ ] `/notifications/preferences`: save channels, quiet hours; "Enable push on this device" on a phone (needs VAPID keys).
- [ ] An act-now alert left alone escalates after 30 min; "I'm on it" stops it.
- [ ] `/notifications/review`: set a noisy type to digest only.
- [ ] Customer page: record opt-in with a note; WhatsApp a test order to yourself once Meta approves the templates.
- [ ] Any database page: Export to Excel opens in Excel; Schedule this view; next day check `/reports/scheduled/[id]` runs.

## 8. Limitations and operator actions

Known limitations:
- **Speed of outside delivery on Vercel Hobby:** the database queues every 2 minutes, but push/email/WhatsApp leave the server only when `/api/cron/deliver` runs:
  immediately if the owner enables `pg_net` and stores Vault secrets `exos_deliver_url` + `exos_cron_secret`; otherwise once a day (09:00 IST cron) or when an owner presses Deliver now.
  Until then, act-now alerts reach people in the app at once but not on their phones at once.
- Unknown WhatsApp numbers are filed under the one company (single-tenant deployment).
- The digest is in-app plus email; there is no separate digest page.
- Role-addressed "today" notifications to roles with many people fan out to each person; watch volume in the first week via the review page.

Operator actions before go-live: apply the migration; Meta Business verification and the 10 `exos_*` templates (mark approved in the console when Meta approves);
set `WHATSAPP_*`, `VAPID_*`, `APP_URL`, `CRON_SECRET`; point Meta's webhook to `/api/whatsapp/webhook`; optionally `create extension pg_net` + the two Vault secrets; record customer opt-ins.
