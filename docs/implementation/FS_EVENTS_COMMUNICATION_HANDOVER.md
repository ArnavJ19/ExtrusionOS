> **Superseded 2026-11-28:** all pending work below is done; see `FS_EVENTS_COMMUNICATION_REPORT.md`.

# Handover — FS workstream "Events and communication" (FS-13, FS-36, FS-48, FS-78, FS-86, FS-127)

Date: 2026-11-27 · Branch: `feat/fs-shop-floor-safety` (working tree, **nothing committed**) · Author: Claude (Opus 5.5) session

The user asked to complete the **fourth-last workstream** of the FABLE_SUGGESTIONS table, "Events and communication":
*"Business changes that reach the right person through tasks, live boards, and messages."* The request: make sure every
item is built and working, integrate them, and show screenshots. Work was interrupted after the database migration and the
server libraries were written; **no UI, no API routes, no tests and no screenshots exist yet, and nothing has been run**.

> Working-tree warning: this branch also carries the uncommitted FS shop-floor/safety work (migration `20261128100000`)
> and the OLO Phase 8 work (`20261127100000`). When committing, stage only this workstream's files (listed in §4).
> `lib/actions/autopilot.ts` and `lib/realtime/live.ts` are shared with that other work — stage hunks, not whole files.

---

## 1. What each item asks for (from `FABLE_SUGEGSTIONS.md`)

| FS | Ask | Section in source |
|---|---|---|
| FS-13 | `domain_events` outbox written in the same transaction as the business change (`job.completed`, `inspection.failed`, `dispatch.gated_out`, `invoice.issued`, `payment.received`, `die.due_for_nitriding`); pg_cron worker delivers to subscribers (tasks, notifications, WhatsApp, schedule, analytics); idempotent subscribers; failures visible. | line ~196 |
| FS-36 | Realtime on a few high-value screens, "updated just now", presence, wall TV. | line ~408 |
| FS-48 | Official WhatsApp Business provider, approved templates (order confirmation, dispatch notice with documents, payment reminder, payment receipt, quote sent, die ready, owner brief); customer opt-in; replies land on the customer record; approval buttons for approvers; every message logged; each type switchable. | line ~506 |
| FS-78 | Save any list as a view, schedule by email/WhatsApp daily/weekly/monthly, Excel export with proper number/date formats, permissions checked at send time. | line ~839 |
| FS-86 | Three levels (act now = push + WhatsApp, today = in-app, FYI = daily digest); per-user channels within role requirements; quiet hours; escalation supervisor → manager for unacknowledged act-now; monthly review of never-opened types and removal. | line ~899 |
| FS-127 | Delivery worker on the existing scheduled jobs: per new notification, read recipient preferences, send by push/email/WhatsApp, record result in the outbound table. | line ~1474 |

## 2. Audit findings (state before this work)

| FS | Before | Evidence |
|---|---|---|
| FS-13 | **Missing.** No outbox. Only `record_events` (UPGRADE_EOS #48), which is written only when someone follows a record. | `supabase/migrations/20261022370000_record_subscriptions.sql` |
| FS-36 | **Already implemented** (FS Phase 4): `lib/realtime/live.ts` (`useLiveTables`, `usePresence`), `LiveRefresh` badge on ~30 screens, `/production/wall`. Only needs the new screens wired in. | `docs/implementation/FS_PHASE4_BATCH_1_REPORT.md` |
| FS-48 | **Stub.** `lib/communications/providers.ts` `WhatsAppBusinessAPIProvider.sendMessage` returns "not wired yet". `whatsapp_templates`, `message_campaigns`, `outbound_messages` tables exist (enterprise phase 3) but no function sends; no webhook, no consent, no inbound. `/communications/whatsapp` page lists templates/campaigns/logs only. | `lib/communications/providers.ts`, `app/(dashboard)/communications/whatsapp/page.tsx` |
| FS-78 | **Missing.** Saved views exist (`saved_list_views`, `public.ap_views`, `components/modules/autopilot-batch8/saved-views.tsx`). No schedules. No Excel (CSV only in a few places). No xlsx library in `package.json`. | — |
| FS-86 | **Partial.** `notification_preferences` exists but only drives record-event digests (digest mode, daily hour, quiet hours, muted categories). No urgency levels, no channels, no notification escalation (task escalation exists separately in `task_escalations`), no review. | — |
| FS-127 | **Missing.** Notifications are in-app only. Email exists (`lib/communications/email.ts`, Resend or webhook) and is used for invites and the FS-38 morning brief (`lib/intelligence/brief-delivery.ts`). No push. | — |

Hosted DB facts checked (project `pkawmdxtmsdgigsehcmb`): pg_cron 1.6.4 installed (jobs `autopilot-hourly/morning/nightly`);
`supabase_vault` installed; **`pg_net` available but not installed**; 14 notification rows; Vercel is on Hobby (daily crons only —
see `supabase/migrations/20261111120000_autopilot_pg_cron.sql` header).

## 3. Design decisions

- **One migration**, additive only: `supabase/migrations/20261129100000_fs_events_communication.sql` (~1,300 lines).
- **Gateways** follow the existing pattern: `public.fs_comms(p_command, p_payload)` for people (company + actor from
  `private.ap_ctx`), `public.fs_comms_worker(p_command, p_payload)` for the server (service role only). Messages for people
  start `AP: ` so `lib/actions/autopilot.ts` `friendly()` shows them.
- **DB does the deciding, server does the sending.** A pg_cron job `fs-comms-tick` every 2 min runs `private.fs_comms_tick()`:
  daily scans → event dispatch → notification fan-out → escalation → FYI digests → report-run queueing → release quiet-hour holds
  → expire stale leases → optional `pg_net` poke of the server. The server route then claims leased work and calls providers.
- **Vercel Hobby limit:** external sends happen when (a) `private.fs_comms_poke()` calls `/api/cron/deliver` through `pg_net`
  (needs the operator to install pg_net and add Vault secrets `exos_deliver_url`, `exos_cron_secret`), (b) a daily Vercel cron,
  or (c) an owner's "Deliver now" button. Without (a), act-now push/WhatsApp is only as fast as (b)/(c) — **must be stated to the user**.
- **Only configured channels are claimed** (`claim` takes `channels`), so a missing API key never burns attempts into "failed".
- **No new npm dependencies**: Excel writer, Web Push (VAPID + aes128gcm) and WhatsApp Cloud API are written on Node `crypto`/`fetch`.
- **Permission at send time (FS-78):** `private.fs_report_rows_as` temporarily sets the recipient's JWT claims
  (`private.fs_claims_as` / `fs_claims_restore`) and calls `public.fs_export_rows` → `public.get_operation_database_page`,
  which re-checks role, company, `*_authorized` views. Same impersonation is used for WhatsApp approval buttons via
  `public.approval_inbox_command`. Both paths are reachable only from `fs_comms_worker` (service role) after verification.
- **No duplicate alerts:** the notifications subscriber skips a role already notified about the same record within 10 min by
  another module; the tasks subscriber skips when an open task already covers the record.

## 4. What has been done (files)

### Created
| File | Content | Status |
|---|---|---|
| `supabase/migrations/20261129100000_fs_events_communication.sql` | All tables, triggers, subscribers, tick, gateways, seed, Realtime, bucket (details §5). | Written. **Never executed** (not replayed in PGlite, not applied to hosted). |
| `lib/comms/commands.ts` | Zod schemas for every `fs_comms` command, `COMMS_READS`, labels (event types, subscribers, urgency, channels, message types, frequencies), pure rules: `urgencyFromSeverity`, `waPhone`, `inQuietHours`, `nextReportRun`, `describeSchedule`, `exportQueryFromView` (parses list-page URL keys `search,status,secondary,dateFrom,dateTo,sort,direction` + relation ids), `indianDateTime`. | Written, not type-checked. |
| `lib/exports/xlsx.ts` | Dependency-free XLSX writer (stored ZIP + CRC32): bold/frozen/filterable header, optional title row, formats INR `#,##0.00`, kg `#,##0.000`, count `#,##0`, `dd-mmm-yyyy` and datetime on IST; `unzipStored` for tests; `XLSX_MIME`. | Written, untested. |
| `lib/exports/database-export.ts` | `databaseSheet(module, role, rows, title)` using `module-config` columns filtered by `resolveColumnLayout` permitted columns (same column rule as the list page); `EXPORTABLE_MODULES`, `isExportableModule`, `exportFileName`. | Written, untested. Imports `components/modules/operations/module-config` on the server — verify it has no client-only imports. |
| `lib/communications/whatsapp-cloud.ts` | Meta Cloud API: `whatsAppConfig(env)`, `templateBody`, `sendTemplate` (permanent vs retry classification), `verifySignature` (X-Hub-Signature-256, constant time), `verifyChallenge` (GET hub.challenge), `parseWebhook` (statuses + text/button/interactive/media messages). Env: `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, optional `WHATSAPP_API_BASE` (http://127.0.0.1 allowed for a local mock). | Written, untested. |
| `lib/communications/web-push.ts` | `vapidConfig`, `generateVapidKeys`, `vapidHeader` (ES256 JWT), `encryptPayload` / `decryptPayload` (RFC 8291 aes128gcm), `sendPush` (404/410 → gone). Env: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`. | Written, untested. |
| `lib/communications/delivery.ts` | `runDelivery(admin, deps)`: tick → claim(channels) → send each notification delivery (email/push/WhatsApp staff alert), each queued WhatsApp event message (replaces `{{app_url}}`), each report run (rows as recipient → xlsx → email attachment, or upload to `report-exports` + 7-day signed link via WhatsApp) → mark results. | Written, untested. |
| `lib/communications/delivery-server.ts` | `appUrl()`, `providerStatus()`, `deliveryDeps()`, `deliverAll(admin)`. (`import "server-only"` was removed — package not installed.) | Written. |
| `app/api/cron/deliver/`, `app/api/whatsapp/webhook/`, `app/api/exports/database/` | **Empty directories only** — no `route.ts` yet. | To do. |

### Modified
| File | Change |
|---|---|
| `lib/actions/autopilot.ts` | Imports `COMMS_READS, commsCommands` from `@/lib/comms/commands`; `COMMANDS.fs_comms = commsCommands`; `...COMMS_READS` added to `READS`; `REVALIDATE.fs_comms = ["/events","/notifications","/notifications/preferences","/notifications/review","/communications/business","/reports/scheduled"]`. Client screens call `autopilotAction("fs_comms", command, payload)`. |
| `lib/communications/email.ts` | `EmailPayload.attachments?: { filename; content (base64) }[]` (passed through to Resend/webhook). |

## 5. Migration contents (`20261129100000_fs_events_communication.sql`)

**FS-13**
- Tables: `domain_events` (unique `company_id, dedupe_key`), `domain_event_subscribers` (per-company on/off), `domain_event_deliveries`
  (unique `event_id, subscriber`; states pending/done/skipped/failed; attempts, back-off, last_error, result), `domain_event_emit_errors`,
  `domain_event_daily_counts`.
- `private.fs_event_catalog()` — 13 event types with subscribers and WhatsApp message type:
  order.confirmed, quote.sent, approval.requested, job.completed, inspection.failed, machine.breakdown, dispatch.gated_out,
  invoice.issued, payment.received, invoice.overdue, die.due_for_nitriding, die.ready, brief.ready.
- `private.fs_emit(...)` inserts event + one delivery per subscriber. Trigger `zzzzz_fs_domain_events` (AFTER INSERT OR UPDATE) via
  `private.fs_event_from_source()` on orders, quotes, expense_ledger, production_jobs, quality_inspections (rejected/rework),
  breakdown_logs, dispatches (`actual_dispatched_at` set), invoices (`issued_at` set), payments (PAID, not REFUND/ADJUSTMENT/credit_note),
  dies (→ active from trial/correction/nitriding…), owner_daily_digests. Emission errors are caught and stored, never block the business write.
- `private.fs_events_scan(company)` daily-ish: invoice.overdue (dedupe per ISO week), die.due_for_nitriding (from `die_health_metrics.next_nitriding_due_date`).
- Subscribers: `fs_sub_tasks` (inspection failed, breakdown, nitriding → `tasks` type `event_followup`, `trigger_key 'evt:<id>'`, least-loaded user of role),
  `fs_sub_notifications` (roles + urgency per type; approval roles via `private.approval_role_allowed`), `fs_sub_whatsapp`
  (customer types need `customer_whatsapp_consents.opted_in`; internal owner_brief/approval_request need employee opt-in; dispatch notice mints an
  `order_status_links` token → `{{app_url}}/status/<token>`; approval request mints one-time `whatsapp_action_tokens` + quick-reply buttons
  `apv:<token>:approve|reject`), `fs_sub_schedule` (breakdown → `private.fs4_breakdown_reflow` → "Re-plan work on <press>" task listing at-risk jobs),
  `fs_sub_analytics` (daily counts).
- `private.fs_events_dispatch(limit)` — `for update skip locked`, subtransaction per delivery, back-off 1/2/4/8 min, failed after 5.

**FS-86 / FS-127**
- `notifications` + columns `urgency` (check act_now/today/fyi), `acknowledged_at/by`, `suppressed`, `fanned_out_at`, `domain_event_id`.
  BEFORE INSERT trigger `a_fs_notification_levels`: urgency from severity (critical→act_now, warning→today, else fyi) unless set;
  type mode `digest_only` → fyi, `off` → suppressed. Pre-existing rows keep urgency null and are never fanned out.
- `notification_preferences` + `act_now_channels` (default push,whatsapp), `today_channels` ({}), `fyi_channels` (digest), `email_enabled`,
  `whatsapp_opt_in`, `whatsapp_phone`. `notification_digests` + `kind`.
- New: `notification_channel_rules` (role × urgency required channels, bypass quiet hours; seeded act_now→push for owner, admin,
  factory_manager, production_manager, quality, dispatch_manager), `notification_type_settings`, `notification_escalation_settings`
  (default on, 30 / 60 min), `notification_escalations`, `notification_deliveries` (unique notification×user×channel), `web_push_subscriptions`.
- `private.fs_channels_for`, `fs_notifications_fanout` (skips the actor's own notification, dealer/broadcast notifications stay in-app),
  `fs_notifications_escalate` (ladder `private.fs_escalation_roles`), `fs_digests_build` (one `fyi_digest` notification + emailed).

**FS-48**: `customer_whatsapp_consents`, `whatsapp_message_types` (10 types, seeded enabled, each linked to a seeded template with
`approval_status = 'pending_provider'` — nothing can send until an owner marks/links an approved template), `outbound_messages`
+ `message_type, domain_event_id, recipient_user_id, payload, attempts, next_attempt_at, lease_until, provider_status, notification_delivery_id, report_run_id`,
`whatsapp_inbound_messages`, `whatsapp_action_tokens`. Inbound: STOP/START change consent; approval buttons verified (hash, unused, unexpired,
same phone) then decided via `approval_inbox_command` as that approver; other customer replies raise a `whatsapp_reply` notification to sales_manager.

**FS-78**: `report_schedules`, `report_schedule_runs` (unique schedule×recipient×window), `private.fs_report_next`, `public.fs_export_rows`
(security invoker, ≤5,000 rows, loops `get_operation_database_page`), `private.fs_report_rows_as`, `private.fs_reports_queue`; private bucket `report-exports`.

**Gateway `public.fs_comms` commands**: events_overview, events_list, event_get, delivery_retry, subscriber_set, prefs_get, prefs_save,
push_subscribe, push_unsubscribe, ack, deliveries, review, type_set, rules_get, rule_set, escalation_set, wa_overview, wa_type_set,
consent_set, consent_get, wa_outbox, wa_inbox, schedules_list, schedule_get, schedule_save, schedule_toggle, recipients.
Roles: console = owner/admin/factory_manager; admin = owner/admin; WhatsApp = owner/admin/sales_manager/sales/accounts; rest = all staff.

**Worker `public.fs_comms_worker`**: tick, claim, mark_delivery, mark_outbound, mark_report, report_rows, push_gone, push_ok, wa_status, wa_inbound.

**RLS/Realtime**: all new tables RLS on, `revoke all`; select grants + policies only for `domain_events`, `domain_event_deliveries`
(console roles), `notification_deliveries` (own or owner/admin), `whatsapp_inbound_messages` (WhatsApp roles). Added to `supabase_realtime`:
domain_events, domain_event_deliveries, notification_deliveries, outbound_messages, whatsapp_inbound_messages.
pg_cron job `fs-comms-tick` `*/2 * * * *` (skipped where pg_cron is absent, e.g. PGlite).

### Known risks to check when the migration is first replayed
1. `private.fs_comms_seed` runs on every gateway call (cheap but writes on conflict-do-nothing); move to tick-only if it shows up in timing.
2. `fs_sub_notifications` uses a PL/pgSQL `case … when … then <statements>` block — confirm it compiles.
3. `fs_comms_tick` calls `private.fs_comms_poke()` which is defined after it (fine at runtime); `revoke` lists both.
4. `fs_event_from_source` uses `new.<column>` per table branch — each branch must only reference that table's columns (re-check `orders.manufacturing_weight_kg`, `dies.ownership_type`, `owner_daily_digests.message`).
5. `extensions.gen_random_bytes` / `extensions.digest` must exist in the PGlite replay (shop-floor migration already uses `extensions.crypt`).
6. `private.ap4_settings(company).status_link_days` is wrapped in an exception block in case the signature differs.
7. Notifications inserted by subscribers pass through `fs_core_entity_source` / `zz_fs_core_entity_link` (registered entity types must exist in-company) — entity ids come from the source row, so they should pass.
8. `fs_export_rows` assumes `get_operation_database_page` returns `{rows, count}` and pages until `count`; verify page size and a 2,000-row export time.
9. `fs_claims_as` sets `request.jwt.claim.sub`, `request.jwt.claim.role` and `request.jwt.claims`; confirm `auth.uid()` on hosted reads them, and that the `*_authorized` views behave when called from a SECURITY DEFINER context.

## 6. What is still to be done (in order)

1. **Replay and fix the migration** in PGlite: write `tests/fs-events-communication-sql.test.mjs` on `scripts/lib/fs-batch4-fixture.mjs`
   (`createBatch4Fixture`, `f.call(rpc, command, payload, actor)`, `f.asService`, `f.seed`, `f.raw`). Cases:
   triggers emit each event once (dedupe), dispatcher delivers each subscriber, retry/back-off/failed after 5, subscriber switched off → skipped,
   tasks subscriber skips when an open task exists, notifications subscriber skips duplicates, breakdown → re-plan task with at-risk jobs,
   urgency trigger and type modes, fan-out channels (required + chosen, unreachable → skipped with reason, quiet hours → held, act-now bypass),
   escalation level 1 then 2 and ack stops it, digest build, WhatsApp: no consent → skipped, consent → queued with params, STOP opts out,
   approval button approves via inbox (wrong phone / reused / expired refused), report schedule save/next run, `report_rows` denied after a
   role change, foreign-company isolation, role refusals (42501) for every gateway command group, `fs_comms_worker` refused for authenticated.
2. **API routes**
   - `app/api/cron/deliver/route.ts` — GET, `isAuthorizedCronRequest(authorization, CRON_SECRET)`, `createAdminClient()`, `deliverAll(admin)`; JSON summary. (Static route wins over `app/api/cron/[schedule]`.)
   - `app/api/whatsapp/webhook/route.ts` — GET `verifyChallenge` → plain-text challenge; POST: read raw text, `verifySignature`, `parseWebhook`, call `wa_status` / `wa_inbound` per item with the admin client, always 200 after a valid signature.
   - `app/api/exports/database/route.ts` — GET `?module=&<list query>`; session client (`createClient` from `lib/supabase/server`), `getSessionContext`, refuse dealers, `isExportableModule`, `rpc('fs_export_rows', {p_module, p_query: exportQueryFromView(search), p_limit: 2000})`, `databaseSheet(module, role, rows, title)`, `buildXlsx`, `Content-Disposition: attachment; filename=exportFileName(...)`, `Cache-Control: private, no-store`.
   - Server action `deliverNowAction()` (owner/admin only, then admin client `deliverAll`) for the console button.
3. **UI** (client components calling `autopilotAction("fs_comms", …)`, style like `components/modules/safety/safety.tsx`; 10-row server paging; loading/empty/error states):
   - `/events` overview (counts by type today/7 days, subscriber health with on/off, failures with Retry, emit errors, recent events) with `LiveRefresh` on `domain_events`, `domain_event_deliveries`; `/events/database` (search, type, state, sort, pager); `/events/[id]` (payload, each subscriber result, linked WhatsApp messages, retry).
   - `/notifications/preferences` (channels per level with role-required ones locked, quiet hours, digest hour, email on/off, WhatsApp opt-in + number, "Enable push on this device" using the service worker + `VAPID_PUBLIC_KEY`, recent deliveries).
   - `/notifications/review` (owner/admin: open rate per type for 7/30/90 days, set active / digest only / off, role rules, escalation minutes, recent escalations).
   - `/notifications/deliveries` (outbox per channel/state; all for owner/admin, own for others).
   - Notifications inbox: urgency badge and "I'm on it" (`ack`) for act-now items (`components/modules/notifications-client.tsx`, `app/(dashboard)/notifications/page.tsx`); links to the new pages.
   - `/communications/business` (message types with on/off and template link, template approval status, provider configured flags from `providerStatus()`), `/communications/business/outbox`, `/communications/business/inbox` (live on `outbound_messages`, `whatsapp_inbound_messages`). Link from the old `/communications/whatsapp` page.
   - Customer detail page: WhatsApp panel (consent with "how they agreed" note, thread of sent/received messages).
   - `/reports/scheduled`, `/reports/scheduled/new` (module, saved view from `ap_views list`, frequency/hour/weekday/monthday, channel, recipients from `recipients`), `/reports/scheduled/[id]` (runs, pause/resume).
   - `ModuleDatabaseClient` (`components/modules/operations/module-database-client.tsx`): "Export to Excel" (link to `/api/exports/database?module=…&<current view query>`) and "Schedule this view" (to `/reports/scheduled/new?module=…&view=…`).
4. **Wiring**: `lib/auth/route-permissions.ts` — add `/events` to `protectedPrefixes` and rules: `/events` owner/admin/factory_manager; `/notifications/review` owner/admin; `/notifications/preferences` and `/notifications/deliveries` staff roles (no dealers); `/communications/business` owner/admin/sales_manager/sales/accounts; `/reports/scheduled` all staff incl. viewer. `lib/navigation/app-destinations.ts` — entries for Events (Activity icon), WhatsApp Business, Scheduled reports. `lib/realtime/live.ts` `LIVE_TABLES` + the five new tables. `public/sw.js` — `push` (showNotification with title/body/tag, data.url) and `notificationclick` (focus/open url). `.env.example` — WHATSAPP_*, VAPID_*, APP_URL, CRON_SECRET note. `vercel.json` — daily `/api/cron/deliver` backstop (Hobby allows daily only).
5. **Pure tests** `tests/fs-events-communication.test.mjs`: xlsx round trip via `unzipStored` (formats, escaping, serial dates IST, sheet names), web-push encrypt→decrypt round trip and VAPID JWT verifies with the public key, WhatsApp signature/challenge/parse, `templateBody`, `exportQueryFromView`, `nextReportRun` vs SQL expectations, `waPhone`, `inQuietHours`, `runDelivery` with fake deps (only configured channels claimed, report denied → skipped).
6. **Checks**: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` (CLAUDE.md §12).
7. **Screenshots** (the user explicitly asked): browser fixture like `scripts/lib/fs-shop-floor-browser-fixture.mjs` + seed + `scripts/fs-events-communication-capture.mjs` → `docs/evidence/FS_EVENTS_COMMUNICATION/`; add a `.claude/launch.json` entry (next free port 4198). Drive: a breakdown and a failed inspection producing events → event console with subscriber results → task and act-now notification → escalation after time travel → preferences → review → WhatsApp console with consent and a mocked Cloud API (local `WHATSAPP_API_BASE`) showing sent/delivered/read and an approval button reply → scheduled report run and the downloaded Excel opened. Desktop 1280 and phone 390 widths.
8. **Report** `docs/implementation/FS_EVENTS_COMMUNICATION_REPORT.md` with the CLAUDE.md §13 completion report, and update memory.
9. **Commit** only this workstream's files when the user asks; do **not** apply the migration to hosted without the user's go-ahead.

## 7. Operator actions before go-live (for the owner)

- Apply `20261129100000_fs_events_communication.sql` to hosted (after the shop-floor `20261128100000` and OLO Phase 8 migrations it builds on are decided).
- WhatsApp: Meta Business verification, a WhatsApp Business number, create the 10 templates named `exos_*` with the seeded bodies (variables `{{1}}…`), approval_request with two quick-reply buttons; when Meta approves, mark them approved in the console; set `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`; point the Meta webhook to `/api/whatsapp/webhook`. Budget is decision #10 in the source document.
- Push: generate VAPID keys (`generateVapidKeys()` in `lib/communications/web-push.ts`), set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
- Fast delivery: `create extension pg_net`; Vault secrets `exos_deliver_url` (`https://<app>/api/cron/deliver`) and `exos_cron_secret` (= `CRON_SECRET`).
- Record customer opt-ins (with how they agreed) before any customer message can go out.

## 8. Commands run so far

None of lint / typecheck / test / build has been run for this work. Only read-only SQL against hosted (schema and constraint inspection).
