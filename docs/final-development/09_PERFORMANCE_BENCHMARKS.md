# 09 — Performance benchmarks

Only measured values are recorded here. Phase 16 (15 Dec 2026) adds database-side measurements from the hosted statement statistics and a local before/after benchmark. **The §50 p95 targets have still not been measured end to end:** that needs representative multi-year data and the factory network.

## First-load JavaScript (13 Dec 2026)

Production build of `feat/final-consolidation` (Next.js 16.5.0, Turbopack) on Windows 11, Node 22.20.0. Measured with `node scripts/check-first-load-budget.mjs`. Budget: 400 KiB gzip per route.

| Route | First-load JS (gzip) | Files | Result |
| --- | --- | --- | --- |
| `/orders` | 364.5 KiB | 25 | pass |
| `/orders/database` | 371.4 KiB | 24 | pass |
| `/scan` | 343.5 KiB | 22 | pass |
| `/ai/factory-assistant` | 344.2 KiB | 22 | pass |
| `/report-builder` | 354.4 KiB | 23 | pass |
| `/systems-configurator/new` | 349.7 KiB | 23 | pass |

Legacy-browser polyfills add 38.7 KiB gzip. They are served with `nomodule`, so browsers with ES module support (every current factory tablet and phone browser) never download them. The script reports them separately and keeps them out of route totals, as Next.js's own "First Load JS" does. Counted the old way, `/orders` (403.2 KiB) and `/orders/database` (410.1 KiB) would exceed the budget.

**Measurement change (AUD-006):** Next.js 16.5 now emits `page_client-reference-manifest.js` as JavaScript with local variables (`const p0 = "/_next/static/chunks/" …`), so the previous text-slicing parser could not read it. The script now evaluates the manifest in an isolated `vm` context, and every missing file names the route and the file.

## §50 objectives: status

| Operation | Target (p95) | Measured | Status |
| --- | --- | --- | --- |
| Standard shop-floor transaction | < 1 s acknowledgement | Server time for floor commands is not separately sampled on hosted yet | Not measured end to end |
| Standard operational page | < 2 s usable | `get_operation_database_page` mean 77 ms, max 132 ms (server only) | Server side well inside; end to end not measured |
| Global search | < 1 s | Not sampled on hosted (too few calls) | Not measured |
| Management dashboard | < 3 s usable | `get_dashboard_snapshot` mean 215 ms, max 1,022 ms; home attention list mean 756 ms, max 1,530 ms | Server side inside; attention list is the bottleneck |
| Critical asynchronous event processing | < 10 s | Delivery worker runs every 2 minutes (pg_cron); overdue deliveries are now a health signal (10-minute threshold) | Bounded by the schedule (~2 min), not by processing; target not met by design |
| Standard document generation | < 5 s | Not sampled | Not measured |

Event processing note: `fs_comms_worker` runs every two minutes and pokes the delivery route through `pg_net`. If the operator enables that poke, delivery follows within seconds of the tick. A 10-second p95 needs either the poke on every event or a one-minute tick; this is recorded as D-43. Nothing in this table is a benchmark under concurrent departmental load. That run needs staging with multi-year synthetic volume, and it remains the open §50 item.

## Phase 16 — database call times on hosted (15 Dec 2026)

Source: `pg_stat_statements` on hosted AlExMS, collected since 29 Oct 2026. Only PostgREST RPC calls are counted. These figures are **server execution time only**; the network between Vercel (`hnd1`, Tokyo) and Supabase (`ap-northeast-1`, Tokyo) is not included. The hosted database holds pilot data only (52 non-empty tables, 108 MB), so the figures do not represent multi-year volume.

`pg_stat_statements` keeps the mean, maximum and spread but no percentiles, so **no p95 is claimed**.

| RPC | Calls | Mean ms | Max ms | Note |
| --- | ---: | ---: | ---: | --- |
| `ap_home_work` (attention) | 12 | 755.9 | 1,530.4 | Slowest. It reads every task hub's rows for every view (`ap_hub_rows` × views) and then sorts. Bottleneck and remediation below. |
| `get_dashboard_snapshot` | 19 | 214.9 | 1,021.8 | Management dashboard; within the 3 s target. |
| `ap_dupes` | 12 | 111.2 | 491.8 | |
| `get_stock_snapshot` | 15 | 88.2 | 270.8 | |
| `approval_inbox_command` | 3 | 81.4 | 127.5 | |
| `get_operation_database_page` | 6 | 76.8 | 132.3 | Operational list page. |
| `consume_api_rate_limit` | 28 | 21.4 | 156.3 | Runs on every request (proxy). |
| `get_unread_notification_count` | 67 | 16.0 | 113.4 | Shell badge. |
| `ap_navigation` | 58 | 14.0 | 71.7 | |

**Separate finding: PostgREST schema reloads.**
- What: PostgREST's schema-cache queries (`pg_timezone_names`, the type, key and relation introspection) ran 444 times, about 440 s in total. That is 17 times the time spent on application calls.
- Cause: every migration and every `NOTIFY pgrst` reloads the schema cache, and with about 830 tables each reload takes about 1–2 s.
- Impact: on a reload, requests made during that time wait.
- Remediation: batch migrations into release windows. This is already the practice for owner-approved applies.

**Bottleneck: the home "needs attention" list (`ap_home_work`).**
- Cost: about 0.76 s of server time on pilot data, growing with every open task row.
- Remediation (not done in Phase 16, to avoid changing a working read without measurement under volume):
  - limit each hub to its first N active rows before the global sort; or
  - keep a per-hub "active count and top rows" summary maintained by the existing task triggers.
- Re-measure after representative data is loaded.

## Phase 16 — row-level policy evaluation (local benchmark)

Source: `node --experimental-strip-types scripts/perf/rls-initplan-benchmark.mjs 50000 7`. It runs the full migration chain in PGlite on Windows 11, Node 22.20.0, with 50,000 synthetic rows and 10 % belonging to another company. Each figure is the median of 7 runs of `select count(*)` as a signed-in owner.

| Policy form | Median ms | Rows visible |
| --- | ---: | ---: |
| Session helper per row (`company_id = get_current_user_company_id()`), 711 of 1,002 policies before Phase 16 | 2,024 | 45,000 |
| Session helper once per statement (`company_id = (select get_current_user_company_id())`), all policies after Phase 16 | 9 | 45,000 |

The rows returned are identical and the speed-up is about 225×. PGlite is single-threaded WebAssembly, so the absolute times are higher than on hosted Postgres; the ratio is the result. The saving grows with the rows a policy examines, so it matters most for database pages, reports and exports over years of records.

## Phase 16 — foreign-key indexes

Before Phase 16, 951 foreign keys on hosted had no index on their referencing columns.
- **Indexed:** the 395 that point at business records (orders, customers, production jobs, dies, profiles, invoices, dispatches and so on). These serve joins, detail pages and parent-record deletes.
- **Not indexed:** foreign keys to `companies` (one row), `app_users` and `auth.users`. These are actor columns, rarely joined and almost never deleted. Indexing them would add write cost for no read benefit (D-42).
- **Duplicate indexes:** 39 groups on hosted, reported but not removed.

## Still to measure

- p95 server response and transaction latency for shop-floor posting, operational pages, search, dashboards, event processing and PDFs (§50)
- RLS and query plans on hot paths with multi-year synthetic volumes
- End-to-end p95 from the factory network, including the network leg. The region concern from the 4 Dec readiness audit is resolved: `vercel.json` now pins `hnd1` (Tokyo), the same metro as Supabase `ap-northeast-1`.
