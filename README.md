# ExtrusionOS

ExtrusionOS is the factory operating system for **Omalco Extrusion Pvt. Ltd.** It covers enquiry to cash for an aluminium extrusion plant: sales and quotations, orders, planning, foundry and billets, dies, presses and post-press, quality and traceability, stock and custody, packing, dispatch, finance, and the doors-and-windows systems configurator.

It is a single-company deployment. Public sign-up is closed and staff join by invitation or owner-issued username logins. The schema keeps `company_id` and Row Level Security on every business table as a safety layer, and the database refuses a second `companies` row (`supabase/migrations/20261109000000_single_tenant_omalco.sql`).

> The canonical development and release record is [`docs/final-development/`](docs/final-development/). Start with `00_MASTER_REQUIREMENTS_MATRIX.md`, `07_IMPLEMENTATION_PROGRESS.md` and `16_CONTINUATION_CHECKPOINT.md`. Batch documents in the repository root (`AUTOPILOT_*`, `NOV_*`, `EOS_*`, `FABLE_*`) are historical and are not proof of current behaviour.

## Stack

- Next.js 16 App Router, React 19, TypeScript, Tailwind CSS
- Supabase Auth, PostgreSQL 17, Storage, Row Level Security, `pg_cron`
- React Hook Form and Zod 4 for validation; `pdf-lib` for documents
- Vercel for hosting

Business rules that must hold under concurrency (stock, allocation, chemistry release, approvals, posting) live in PostgreSQL functions and triggers. TypeScript in `lib/` validates input, calls those commands and shapes results. React components do not hold business rules.

## Repository layout

```txt
app/(auth)/           login, invitation acceptance, access gates (no public sign-up)
app/(dashboard)/      staff workspaces: orders, production, foundry, dies, quality, inventory, dispatches, payments, tasks, ...
app/floor, app/safety shop-floor station workspaces (PIN/token sessions, offline queue)
app/portal/           customer and dealer portal (restricted fields only)
app/api/              PDFs, cron, health, webhooks, exports, edge-agent intake
components/           layout, shared UI and module components
lib/                  commands, validation, calculations, PDF, auth and permissions
supabase/migrations/  the authoritative, append-only migration chain
supabase/schema.sql, rls.sql  the original baseline that the migration chain builds on
sql/                  schema and security contracts checked after replay
scripts/              replay, contract generation, verification and evidence scripts
tests/                unit, PGlite database and Playwright browser tests
docs/                 architecture, database, KPI dictionary, runbooks, evidence
```

## Local setup

1. Use Node 22 (`engines.node`). Install with `npm ci`.
2. Copy `.env.example` to `.env.local`. Point it at a **local or staging** Supabase project, never at production, for development.
3. Build the schema the way the replay harness does (`scripts/lib/migration-chain-replay.mjs`): `supabase/schema.sql`, then `supabase/rls.sql`, then every file in `supabase/migrations/` in filename order. `npm run test:replay` proves that order from empty.
4. `npm run dev`.

`SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, provider tokens and signing secrets are server-only. See `docs/DEPLOYMENT_AND_ENVIRONMENT.md` and `docs/final-development/13_EXTERNAL_CONFIGURATION_REGISTER.md`.

## Checks

| Command | What it proves |
| --- | --- |
| `npm run lint` | ESLint, including repository rules (no wildcard selects, server-only boundaries) |
| `npm run typecheck` | TypeScript against generated database types |
| `npm run build` | Production build |
| `node scripts/check-first-load-budget.mjs` | First-load JavaScript budget per key route (after a build) |
| `npm run test:unit` | Pure logic and source-contract tests |
| `npm run test:database` | SQL behaviour on disposable PGlite databases built from the full migration chain |
| `npm run test:browser` | Playwright journeys against loopback-only fixtures (`npx playwright install chromium` once) |
| `npm run test:replay` | From-empty replay of every migration |
| `npm run test:postgres` | Native PostgreSQL 17 replay plus real multi-backend concurrency checks. Needs `FS_REPLAY_DATABASE_URL` for a local database named `fs_replay`, or `FS_REPLAY_DOCKER_CONTAINER` |
| `npm run db:replay` / `npm run db:contracts` | Replays into an isolated local Supabase and checks generated types, states and the trigger catalogue |
| `npm audit --omit=dev --audit-level=high` | Runtime dependency advisories |

None of these commands touch a hosted Supabase project. CI runs the same gates in `.github/workflows/fs-quality.yml` and `.github/workflows/database-contracts.yml`; the `Release gate` job requires every one.

## Releasing

Hosted migrations and production deployments are applied only by an authorised release owner, following `docs/final-development/11_MIGRATION_AND_DEPLOYMENT_PLAN.md`. Development completion and factory acceptance are tracked separately in `docs/final-development/10_FACTORY_ACCEPTANCE_CHECKLIST.md`.
