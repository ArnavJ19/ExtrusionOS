# Acceptance continuation, 20 October 2026

The current instruction prioritizes issues whose acceptance remains open. Work
continues on the existing `codex/v1` checkout. Pre-existing PDF/report, allocation,
finance and register changes are preserved. No extra Git branch or worktree was
created. This report is in progress; it is not a full-system acceptance certificate.

## Isolated environment

Docker Desktop was unavailable at intake. Its stale socket directories were
preserved, rather than deleting data or resetting Docker:

- `C:/Users/arnav/AppData/Local/docker-secrets-engine.pre-extrusionos-acceptance-20261020`
- `C:/Users/arnav/AppData/Local/Docker/run.pre-extrusionos-acceptance-20261020`

After the desktop session restarted, the same stale socket error recurred. The
two newly stale socket-only folders were also preserved with the suffix
`.pre-extrusionos-acceptance-resume-20261020-2158`. Containers and database volumes
were not reset; all synthetic fixtures survived recovery.

Docker now runs. A new local Supabase project, `extrusionos-acceptance-20261020`,
uses API port 55431, PostgreSQL port 55432 and application port 3410. It is not
linked to a hosted project. All business records and users are synthetic fixtures.
Native Supabase Auth, REST, PostgreSQL and Storage are running; authentication is
not replaced with SQL claims or intercepted browser requests.

Task-private configuration, credentials and generated results are under:

`C:/Users/arnav/.codex/visualizations/2026/10/20/01a1597d-92d8-70a3-aa74-dcd7ff8b2bad/acceptance-staging/`

Do not commit `status.private.json`, `fixtures.private.json`, the private startup
log, browser traces or password-bearing browser snapshots. Portable evidence must
contain sanitized result summaries only.

## Evidence so far

| Check | Actual result | Boundary |
| --- | --- | --- |
| Native historical baseline/candidate source order | 37 files replay; `0033_enterprise_phase_24_command_center.sql` fails because `public.tasks` is missing | A00 remains open. The source branches do not provide a verified linear historical order. No table or function was invented to pass replay. |
| Current catalog reconstruction | 175 public and seven private tables, 23 views, 294 functions and 600 policies reconstructed over native Auth/Storage | Saved R25 metadata, SHA-256 `96c997b87247abb9fc085b8772c1cc75dbb609717e89bf55dabbda086eab6ee7`; not a fresh hosted catalog or historical replay. |
| Real Auth fixtures | 19 accounts, two companies, three dealers, all 15 business roles and a suspended user | Local test accounts; no real customer data or external messages. |
| Auth/REST/RLS/Storage matrix | 84 checks pass | Includes direct priced orders, exact retries, foreign customer rejection, raw commercial-column denial, authorized masks, reservation role matrix, upload/upsert/download/delete boundaries. |
| Independent-session races and finance detail | 25 checks pass | Six races explicitly observe distinct blocked PostgreSQL backends. Covers supplier overpayment, exact/conflicting payment retries, direct-order numbers/retries/conflicts and finance-only expense views. |
| Existing browser smoke suite | Four pass, zero skips | Real sign-in, consolidation, dispatch entry, returned-dispatch accounting and per-user notification isolation; wider journeys remain separate. |
| Reserved-stock to retained invoice, return credit and refund | 21 real-token checks pass after the local repair | 1,200 kg synthetic opening lot; 300 kg / 300 m / 50 pieces shipped; stock remains 900 kg / 900 m / 150 pieces after remainder cancellation, return status and refunds. Invoice INR 75,000 + INR 13,500 GST = INR 88,500; cash INR 20,000, reversed adjustment INR 10,000, reversed/replaced full credit INR 88,500, partial/corrected/final refunds totaling INR 20,000, final net cash and customer credit both zero. Over-refunds and unsupported receipt reversal reject. No physical return is asserted. |
| Posted-reservation lifecycle edge regression | Both baseline transition cases fail; all 28 repaired checks pass, including preflight | Whole candidate script runs in PGlite; real-token chain also passes in native local PostgreSQL. |
| Standard checks | Lint, typecheck, production build and 1,814 tests / 76 suites pass; zero failures, skips or cancellations | This is the complete rerun after the earlier interrupted run; interrupted logs are not counted as passing. Build uses synthetic public Supabase configuration and a separate output folder. Later acceptance-script additions require another focused lint check. |

The early acceptance harness made incorrect assumptions about subscription date
fields, vendor classification, invoice initial state, delivery proof format and
the reservation reader's response shape. These were corrected to the actual
source/catalog contract. They are harness corrections, not product defects or
evidence that constraints should be relaxed.

## Reproduced acceptance blocker and repair

The complete R04/R10/R11 chain exposed a real remaining defect: after a posted
partial shipment, cancelling the unconsumed hold makes later returned/damaged
delivery transitions fail in `private.assert_dispatch_ready`. Its old reservation
branch accepts only active/consumed reservations even when a matching immutable
posting already exists. The real local HTTP workflow reproduced the rejection.

Forward source file:
`supabase/migrations/20261020142106_posted_reservation_delivery_lifecycle.sql`.
It adds one closed private predicate and changes one reservation-eligibility
condition. Existing production, QC, finishing, packaging and capacity code is
otherwise identical, verified against the previous function body.

Closed holds qualify only with exactly one matching consumption entry, complete
immutable source identity and equal posted kg/metres/pieces, retained initial
units, verified manifest rows and bounded quantities. Missing, ambiguous,
nonfinite, mismatched or null evidence rejects. New shipments still require the
ordinary active-reservation stock writer. Client execution stays revoked. No
table, RLS policy, public endpoint or general write grant is added.

The candidate is installed **only locally**. Complete before/after comparisons
of stock, reservations, consumptions, packing, dispatches, invoices, payments and
inventory transactions prove that its DDL changes no business row. It is not
applied to hosted Supabase or deployed.

## Harness repairs

The Windows runner previously used `spawn("npx.cmd", ...)`, which throws EINVAL.
It now starts the installed Playwright CLI with the running Node executable.
Remote staging remains the default; local HTTP requires explicit mutation opt-in,
loopback hosts and separate ports, and still rejects current-project credentials.

The browser originally failed real login because the development content policy
excluded the selected local Supabase origin. It now admits only that exact
loopback origin and its WebSocket equivalent in development. Production and test
configuration receive no local exception. The surrounding pre-existing PDF
tracing changes in `next.config.ts` are preserved.

## Remaining work

Production/finishing/packing, allocation/scheduling contention, configurator/dealer
journeys, PDF delivery/layout and the remainder of the acceptance matrix still
need their recorded checks. Historical/physical source-document reconciliation
and actual hosted application/operator acceptance remain open.

Automatic approval review rejected a read-only hosted metadata query because it
targeted the hosted project beyond the stated local-only testing boundary. That
query was not retried indirectly. Subsequent work uses saved metadata and the
disposable local stack. Fresh hosted metadata, hosted application of the repair
and deployment require the appropriate explicit authorization and verification.
