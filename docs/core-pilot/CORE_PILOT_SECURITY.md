# Core pilot security evidence

## Executed local checks

The exact candidate's SQL contracts passed during native PostgreSQL 17.12 replay. The native runner used an isolated, unpublished-port PostgreSQL container and synthetic identities for two companies. It did not contact hosted Supabase Auth or a hosted database.

| Gate | Result | What it establishes |
| --- | --- | --- |
| Critical history direct-write boundary | Passed, 204 refusals | All actor attempts against four protected audit/history relations were refused; anonymous access was refused. |
| Staged role mutation matrix | Passed, 3,672 refusals | All 15 staff/dealer roles were checked against the fixture's listed critical tables and insert/update/delete actions. |
| RPC role and input matrix | Passed, 204 role checks and 459 role/input checks | Expected allowed roles, denied roles and invalid payload boundaries in the staged matrix. |
| Tenant row visibility | Passed, 68 checks | The staged matrix's selected rows and RPC read paths were checked across roles and tenant identities. |
| Concurrent command/idempotency checks | Passed | Separate native backend PIDs overlapped; chemistry, die, nitriding and other batch submissions committed one record/audit where expected. Allocation, lab holds, invitations, and interrupted posting exercised blocking or rollback gates. |
| Private Storage policy matrix | Passed, 306 checks | Three private buckets, 17 synthetic identities, SQL RLS/API-table grants, dealer internal-document refusal, foreign-company refusal and dealer deletion refusal. |

The checked-in [`fs-permission-matrix.json`](../../tests/fixtures/fs-permission-matrix.json) defines its scope: critical history and selected FS mutation boundaries, not every table, RPC or bucket in the repository. The 15-role matrix includes owner, admin, sales, production, factory, inventory, dispatch, accounts, quality, viewer and dealer roles. Batch 3 separately exercised storage policies. A SQL policy result does not prove that Supabase's hosted Storage HTTP API, JWT session, or object service behaves the same way.

## Control ownership

- Supabase Auth issues and validates user sessions. Server actions derive actor and company from the authenticated server session. The database's `auth.uid()`, active `app_users` record and company-scoped policies remain the authorization boundary for protected commands.
- PostgreSQL grants and RLS constrain direct table access. Sensitive writes flow through scoped RPCs, triggers or audited commands; protected journal rows are not direct-write surfaces. Transactions and row/advisory locks protect the exercised races; idempotency keys preserve the original result for exact retries.
- Accounts owns supplier liability, monetary review, payment and Tally export decisions. Inventory and quality own their separate receipt and material-release decisions. Foundry production commands retain lot, heat, chemistry and billet identity; dispatch requires current quality/packing/weight evidence. The executed cases demonstrate selected database enforcement, not all shop SOP decisions.
- Storage policies own company and document-type boundaries for object metadata and access. Object upload, download and deletion bytes remain an independent integration check.

## Gaps before pilot acceptance

- The native tests use `SET ROLE` and synthetic JWT claim settings. They do not exercise a real GoTrue sign-in, refreshed/expired/revoked JWT, MFA enrollment, or a browser's authenticated session.
- The 15-role staged matrix does not exhaustively cover every one of the repository's public tables, RPCs, Storage buckets, or every row/action combination. Customer portal identities and signed public links need their dedicated end-to-end checks.
- Storage tests check database policy behavior and grants. They do not upload, retrieve, expire or restore actual object bytes through the hosted Storage API.
- The current hosted migration ledger, deployed grants and RLS definitions were not queried. Historical access registers are context only, not hosted evidence.
- User identities, real Omalco access groups, approved procedures, site network controls, device credentials, instrument commissioning and factory signoff remain outside this synthetic run.

The PGlite `npm run test:database` layer emitted passing TAP checks through #1353, but its process handle disappeared before a final summary was captured. The run is incomplete and has no durable terminal log; do not count it as a passed suite. Local SQL verification does not establish isolated hosted staging, factory pilot readiness, factory acceptance, or production system-of-record approval.
