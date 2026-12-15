# 06 — Security and access matrix

Status: **§46 verified in Phase 15 (15 Dec 2026)**; see the section below. Earlier pass (13 Dec): repository-level checks only. The role-by-role access matrix, RLS/grant review of the security-definer routines and portal field exposure have not yet been re-audited (see `16_CONTINUATION_CHECKPOINT.md`).

## Repository security (13 Dec 2026)

| Check | Result |
| --- | --- |
| Visibility | Public (`gh api repos/ArnavJ19/ExtrusionOS`) |
| `main` protection | None. A ruleset is prepared at `.github/rulesets/main-release-protection.json`, not applied (D-02). |
| Tracked env files | Only `.env.example` and `.env.staging-e2e.example` |
| History pattern scan | No live credentials found. False positives only: `sb_secret_fixture…` in a test, SHA-256 digests, PNG base64. Values were never printed. |
| Runtime dependency audit | `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities on the current lockfile (the 4 Dec critical `next` advisory is resolved by Next 16.5) |

## Recommendations (need owner authorisation)

1. Make the repository private before any real factory data, customer names or a staging URL is referenced in it. Public history already contains audit outputs and evidence bundles describing the system's controls and gaps.
2. Run GitHub secret scanning (or gitleaks/trufflehog) over full history as a second, independent check. The pattern scan above covers common key shapes only.
3. If any real credential is later found in history, rotate it first. Rewriting shared history needs explicit authorisation and does not remove copies already fetched.
4. Keep `audit-output/` and `docs/evidence/` out of a public tree, or move them to private storage, with a retention policy.

## Audit evidence change in this pass

`20261213100000_aud001_chemistry_audit_evidence.sql` restores append-only audit rows for every chemistry recording and approval. The trigger function is `security definer` with `search_path = pg_catalog`, revoked from `public`, `anon` and `authenticated`, and only inserts into `public.audit_logs`, whose direct writes stay denied to every staff role (asserted by `scripts/verify-fs-postgres.mjs`).


## Phase 15 — Complete security verification (§46, 15 Dec 2026)

Authorization is enforced at the server and database boundaries. Navigation and hidden buttons are not relied on.

The database half is re-derived from the live catalogue on every call to `private.p15_security_checks()`, shown at `/settings/security/verification` (owner and admin). The same checks run in:
- PGlite (`tests/phase15-security-sql.test.mjs`);
- the PG17 replay contract (`sql/fs-schema-contracts.sql`, Phase 15 block), which fails if any check fails.

The application half is the static test `tests/phase15-security-unit.test.mjs`.

| Area | Result | Evidence |
| --- | --- | --- |
| Authentication | Supabase Auth. Staff log in with username and password (owner/admin created); public sign-up is closed. | `lib/actions/sign-in.ts`, CLAUDE.md §0 |
| Session management | PostgREST runs `private.require_staff_session` before every request, so inactive or suspended staff are refused at the database. Login history and devices are on `/settings/security`. | `authenticator` role config (hosted), `app/(auth)/verify-access` |
| Staff access | Roles come from `app_users`, never from the browser. | `lib/auth`, `getSessionContext` |
| Multi-tenant isolation | Single company (guard trigger). Every table keeps `company_id` and RLS. **Pass: RLS is on for every public table** (824). | check `rls_enabled` |
| Site-level isolation | Retail counters and inventory sites are scoped through `inventory_retail_sites` and stock locations (Phase 10, D-25). | P10 rows in `00_MASTER_REQUIREMENTS_MATRIX.md` |
| Role-based permissions | `lib/auth/route-permissions.ts` (route) and `can()` (action), rechecked in each security-definer command through `private.olo_actor(roles)`. | unit test (pages), SQL tests per phase |
| Resource-level authorization | Commands check company plus record ownership or state (for example, approval inbox authority bands and second approver). | `private.approval_role_allowed`, `authority_enforce` |
| Database grants | **Fixed in Phase 15.** `anon` held SELECT on 153 public tables, REFERENCES/TRIGGER on 173, and usage on sequences; default privileges gave the same to every new table. All revoked, now and by default (D-38). `authenticated` loses TRIGGER, REFERENCES and MAINTAIN. RLS already returned no rows to `anon`; this removes the reliance on policies alone. | checks `anon_relation_privileges`, `authenticated_table_privileges` |
| RLS | No policy admits every row. | check `permissive_policies` |
| Security-definer functions | **Pass:** all 571+ fix their search path. | check `definer_search_path` |
| RPC exposure | Only 3 public security-definer functions run without signing in, each checking a hashed credential: `ap_order_status`, `ingest_foundry_instrument_packet`, `record_instrument_rejection`. Private session helpers stay callable because PostgREST and policies need them; they return nothing without a session. | checks `signed_out_functions`, `private_definer_signed_out` |
| Service-role usage | `lib/supabase/admin.ts` only, imported by server routes and actions. No client module imports it; no `NEXT_PUBLIC_*SERVICE_ROLE*` exists. | unit test |
| Server-only boundaries | Client modules (`"use client"`) never reference the admin client or the key. The key is not a public environment variable, so it is never in a browser bundle. | unit test |
| Storage policies | Every bucket policy requires the company folder (`foldername[1] = company`) and a role. Restrictive policies keep registered drawings and attachments from being replaced or removed. `customer-service-private` is server-only. | storage policies in replay |
| Public tokens | Order-status links, confirmation, payment and document-verification tokens are stored as SHA-256 digests or HMAC-signed, expire, and can be revoked. Signed-out pages use security-definer reads or the server admin client, never a table. | `ap_order_status`, `lib/financials/payment-link.ts` |
| Customer portals | Customer API keys are bearer tokens checked by digest. Portal pages require sign-in and read through scoped views. | `app/api/customer/v1`, `app/api/portal` |
| Dealer portals | Dealer users carry `dealer_id`. Policies and actions scope to it, and internal-only actions refuse dealers. | `get_current_user_dealer_id`, actions |
| File uploads | Cross-site uploads are refused. Type is checked by content, size is limited, and the path is built from the session company. | `app/api/service-files/route.ts` |
| Reports | PDF and report routes check `can(role, read, resource)` and load through company-scoped loaders, with `Cache-Control: private, no-store`. | `app/api/pdf/*` |
| Exports | `/api/exports/database` refuses dealers and reads `*_authorized` views, so columns follow the role. | route source |
| Scheduled communications | Cron and delivery queues run only behind `Bearer $CRON_SECRET`, compared in constant time. | `lib/jobs/cron-auth.ts` |
| Rate limiting | The proxy applies a database-backed limiter, keyed by hashed IP or user, to every request except the liveness probe. | `proxy.ts`, `api-rate-limit-sql.test.mjs` |
| CSRF protection | The proxy refuses any state-changing request from another origin (`Origin` / `Sec-Fetch-Site`). Supabase cookies are SameSite=Lax. | `lib/security/origin.ts` |
| Content security policy | Per-request nonce with `strict-dynamic`, plus HSTS, `X-Frame-Options: DENY`, `nosniff`, a referrer policy and COOP. | `proxy.ts`, `next.config.ts` |
| Webhook signatures | WhatsApp webhooks are verified by HMAC-SHA256 (`X-Hub-Signature-256`) in constant time before anything is read. | `lib/communications/whatsapp-cloud.ts` |
| Device credentials | Instrument tokens are 64-hex values stored as SHA-256 digests per enabled device. A rejected packet is recorded. | `ingest_foundry_instrument_packet` |
| Sensitive financial information | Money and cost columns are hidden outside finance roles through `*_authorized` views and role checks (Phase 11/12 redaction). | P11/P12 tests |
| AI provider data exposure | External AI is off unless the company enables it. Document images go to the provider only for owner, admin or accounts, because a photograph cannot be redacted. Governance read is P12-03. | `lib/ai/factory-assistant-server.ts`, `/ai/governance` |

Open items needing the owner: make the repository private, apply the `main` ruleset and decide artifact retention (D-40, `05_REPOSITORY_SECURITY_REPORT.md`).
