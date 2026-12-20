# 13 — External configuration register (§57)

**As of:** 19 Dec 2026. Names only. **No secret value appears here.** Production variables were read from the Vercel project's environment list with values left encrypted. Hosted Supabase state was read with SQL that reads only counts and catalog entries.

## 1. Hosting

| Dependency | State | Owner decision |
| --- | --- | --- |
| Supabase (Postgres, Auth, Storage, pg_cron, pg_net), region `ap-northeast-1` | Live. Free plan: **no provider backup and no point-in-time recovery**. Auto-pauses when idle. Ledger: 571 migrations, latest Phase 14 review fix; Phases 15–20 not applied. Data: 1 company, 2 staff accounts, 0 orders. | D-47 (plan), D-41/44/46/49/51 (applies) |
| Vercel, project `omalco-extrusion-erp`, region `hnd1` | Production deploys from `main`; previews per PR | — |
| GitHub `ArnavJ19/ExtrusionOS` | **Public**. Secret scanning and push protection on; Dependabot security updates off; no `main` ruleset | D-02, D-03, D-40 |

## 2. Environment variables

"Set" means present in Vercel production on 19 Dec 2026. Purposes come from `.env.example` and the code that reads each variable.

| Variable | Purpose | Production | Needed for |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL | Set | Everything |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (`…_ANON_KEY` legacy) | Browser key | Set (publishable) | Everything |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only admin key; never in client code | Set (sensitive) | Staff logins, invitations, scheduled routes |
| `APP_URL`, `NEXT_PUBLIC_APP_URL` | Links in email, push and WhatsApp | **Not set** | Invitation and notification links |
| `CRON_SECRET` | Bearer secret for Vercel Cron and the database delivery poke (16+ characters) | **Not set** | Scheduled HTTP routes, notification delivery poke (D-43) |
| `STAFF_LOGIN_EMAIL_DOMAIN` | Hidden sign-in domain for username-only staff logins | Not set (code default) | Staff direct logins |
| `RESEND_API_KEY`, `EMAIL_FROM` | Outbound email | **Not set** | Invitations, statements, digests by email |
| `EMAIL_WEBHOOK_URL`, `EMAIL_WEBHOOK_SECRET` | Optional email webhook | Not set | Optional |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_API_BASE` | Meta WhatsApp Business Cloud API | **Not set** (Meta business verification and templates first) | WhatsApp summaries and alerts (FS-48) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web push | **Not set** | Push notifications (FS-127) |
| `GST_PROVIDER_MODE`, `GST_PROVIDER_SANDBOX_URL`, `GST_PROVIDER_PRODUCTION_URL`, `GST_PROVIDER_TOKEN`, `GST_PROVIDER_COMPANY_ID` | E-invoice / e-way bill provider (GSP) | **Not set**; no provider chosen | Gate `fin_gst` |
| `FINANCE_PAY_LINK_ORIGIN`, `FINANCE_PAY_LINK_SECRET` | Signed invoice payment links | Not set | Customer pay links |
| `FINANCE_BANK_FEED_URL`, `…_TOKEN`, `…_COMPANY_ID`, `…_ACTOR_ID`, `…_ACCOUNT` | Optional hourly bank statement feed | Not set | Bank reconciliation feed |
| `CUSTOMER_DOCUMENT_ORIGIN`, `CUSTOMER_DOCUMENT_SECRET` | Signed customer document links | Not set | Shared documents |
| `FS_CUSTOMER_PAYMENT_ORIGINS`, `FS_CUSTOMER_WEBHOOK_DESTINATIONS`, `FS_CUSTOMER_WEBHOOK_SIGNING_KEY` | Customer payment origins and outbound webhooks | Not set | Optional integrations |
| `HEALTH_CHECK_TOKEN` | Protected health endpoint | Not set | External uptime check |
| `NVIDIA_API_KEY`, `NVIDIA_DOCUMENT_VISION_MODEL` | AI assistant and document reading | Not set | AI features (governed on `/ai/governance`) |
| `VERCEL_GIT_COMMIT_SHA` | Set by Vercel on every build | Automatic | Release identity; engineering gate matching (§55) |

Without `CRON_SECRET`, the two Vercel cron routes (`/api/cron/morning`, `/api/cron/deliver`) refuse every call (`lib/jobs/cron-auth.ts`). The pg_cron jobs inside the database still run. Without `RESEND_API_KEY`, invitations cannot be emailed: staff join by owner-created direct logins (`20261207100000`). Both are external configuration, not code defects. They are listed here and in `15_FINAL_RELEASE_REPORT.md` §8.

## 3. Devices and floor equipment

| Item | State | Gate |
| --- | --- | --- |
| Edge agent (`scripts/foundry-edge-agent.mjs`, `scripts/edge/`) for the weighbridge, platform scales, spectrometer, press PLC (Modbus TCP read only), ovens, energy meters and CSV drops | Software ready. No device registered on hosted. Each device starts as `not_confirmed` and needs commissioning with a reference. | `fac_equipment` |
| OPC UA / MQTT clients | Not built (D-17) | — |
| QR label printers and scanners (keyboard-wedge) | Label formats EO/EO2 implemented; no station hardware recorded | `fac_qr` |
| Shared floor stations (PIN or badge, 15 minutes) | Implemented | `fac_walkthroughs` |

## 4. Accounting and compliance

| Item | State | Gate |
| --- | --- | --- |
| Tally export and import | Export implemented (`/invoices/tally`). Round-trip not verified with Omalco's Tally company. | `fin_tally` |
| GST e-invoice / e-way bill | Provider adapter implemented. No provider contract and no sandbox credentials. | `fin_gst` |
| Bank statement feed | Optional adapter; not configured | — |

## 5. Backups (D-47)

| Item | State |
| --- | --- |
| Provider backup / PITR | None (Free plan) |
| Off-provider encrypted copies (`scripts/dr/backup-database.mjs`, `backup-storage.mjs`) | Scripts tested locally (restore drill 9/9 on PG 18.3). No hosted copy taken; no off-provider place named; no key custodian named. |

## 6. Credentials custody

No credential is stored in the repository. The scan of the tree and 252 commits found none (`05_REPOSITORY_SECURITY_REPORT.md`). Vercel holds the production variables; the Supabase dashboard holds the database password. Who else holds each credential, and how it is rotated, is an owner decision under D-47 (c) and D-40.
