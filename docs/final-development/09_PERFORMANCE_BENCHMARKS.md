# 09 — Performance benchmarks

Only measured values are recorded here. The p95 latency targets in the directive (§50) have **not** been measured yet: that needs a staging environment with representative data and the factory network.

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

## Still to measure

- p95 server response and transaction latency for shop-floor posting, operational pages, search, dashboards, event processing and PDFs (§50)
- RLS and query plans on hot paths with multi-year synthetic volumes
- Vercel `iad1` ↔ Supabase `ap-northeast-1` round-trip cost (raised in the 4 Dec readiness audit)
