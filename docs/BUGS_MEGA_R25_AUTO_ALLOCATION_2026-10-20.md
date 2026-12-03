# Automatic billet allocation and hosted follow-up

Date: 20 October 2026 (Asia/Kolkata). Development checkout: `.worktrees/codex-v1`.

## Outcome

R25 is fixed in code and its migration is applied. Automatic allocation now agrees with the existing manual allocator on normalized alloy/temper and exact dispatched-profile eligibility. Four retained baseline failures establish the defects. Forty-four new SQL checks pass, and the complete suite passes **1,725 tests / 76 suites**, with no failures, skips or cancellations.

R24's read endpoint was already applied when this continuation started. Its definition/grants were verified instead of applying it again. The complete historical issue register remains in `BUGS-MEGA.md`; original audit findings and unresolved acceptance boundaries are retained.

## Change and security

The old priority allocator could miss ` 6063 ` / ` t6 ` stock accepted by the manual writer. It could also allocate a T5 billet to a fully produced T5 profile on a dispatched order merely because that order's T6 profile still needed work.

The forward migration reuses `private.order_profile_needs_billet_allocation`, trims and case-folds alloy/temper identically to the manual writer, checks the locked order and current requirement, and excludes free-stock rows already linked to production. Existing priority/date precedence and in-house-source preference are retained, with deterministic tie ordering. A missing business role explicitly rejects.

The existing allocator remains security-definer with `search_path=public,private`. PUBLIC, anonymous and authenticated callers cannot execute it directly; existing authorized workflows call it internally. No table, index, RLS policy, new endpoint, dependency or general write grant is added. The migration does not rewrite existing billet allocations or physical quantities.

## Migration and hosted evidence

Target: `pkawmdxtmsdgigsehcmb`, matching the local application URL. The selected Supabase plugin was used for project discovery, SQL checks, advisors, migration application and ledger verification.

| Item | Verified result |
| --- | --- |
| R24 ledger | `20261020085531` / `manual_billet_allocation_options`, already present at intake |
| New migration file | `20261020090729_priority_billet_allocation_integrity.sql`, created with Supabase CLI 2.109.1 |
| R25 hosted ledger | `20261020092500` / `20261020090729_priority_billet_allocation_integrity` |
| R25 application time | 09:25:00 UTC / 14:55:00 IST |
| Exact R25 body | Matches the reviewed source; normalized source MD5 `b67a901487c6ff8cc10db9d3c8511694` |
| Internal writer ACL | Anonymous=false; authenticated=false; fixed search path retained |
| Final inventory | 182 local SQL files / 170 distinct versions; 86 hosted ledger rows |
| October source comparison | All 29 files have expected objects/final bodies represented; no current gaps |
| Catalog | 175 public business tables with RLS; 23 views; 294 public/private functions; 600 policies |
| Deployment preflight | All 16 groups execute and pass required-object, privilege and trigger checks; 24 RPCs / 14 columns |
| R24 runtime read | 48 of 48 existing billets return valid company-scoped pages under authenticated SQL role |
| R24 negative controls | Anonymous and missing-identity calls reject |
| R25 runtime execution | Deployed allocator executes successfully inside an explicitly rolled-back transaction |
| Rollback verification | Complete row digests for billets, orders, requirements and notifications are unchanged |
| Retained recorded totals | 10 orders; 48 billets; 13,711.728 kg; zero invoices/payments |

The seven read-only historical exception queries cover billet links, allocation counters, direct-order commercial lines, mixed adjustment/return credit, cancelled-order stock/holds, finishing receipts and packaging material evidence. Each returns zero exceptions. Empty exception sets and recorded mass totals do not attest physical inventory or reconstruct unknown historical source documents.

Security advisory counts are unchanged: 22 security-definer views, 57 authenticated security-definer entry points, one private RLS table without client policies and leaked-password protection disabled. The views are existing explicit company/role-filtered masking projections; changing their access model requires separate review. The private request table intentionally has no client policies or grants. These findings remain visible. Relevant references: [view advisory](https://supabase.com/docs/guides/database/database-linter?lint=0010_security_definer_view), [RPC privilege guidance](https://supabase.com/docs/guides/api/securing-your-api), [password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection).

## Verification

- Initial reproduction: four of five scenarios fail, plus the enclosing case. The full-covered-order control passes.
- New SQL regressions: **44 passed**, including exact material/profile rules, active jobs, terminal orders, incompatible stock, source/priority/FIFO order, retries, allowed/denied roles, inactive/foreign identities, ACLs and late-write rollback.
- Focused integration: **165 passed**, including R21/R22/R24 and the whole audit-catalog fixture.
- Existing allocation panel: **30 passed** after correcting the test's unmount event ordering.
- Final standard `npm test`: **1,725 passed / 76 suites**, zero failures/skips/cancellations.
- `npm run lint`, `npm run typecheck`: passed. `npm run build`: passed, 154 generated pages, using synthetic public Supabase build values.
- Full R24 and R25 scripts replay against an empty reconstruction of the fresh hosted catalog using PGlite PostgreSQL fixtures, with explicit limits below.
- Source comparison, hosted function-body/ACL checks and deployment preflight pass.

The first broad run could not find Chromium in the sandbox-specific cache. Selecting the existing `C:/Users/arnav/AppData/Local/ms-playwright` cache then exposed the sandbox's loopback restriction. Browser verification ran with the installed Chromium and loopback access. The next complete run passed 1,724 checks and exposed one existing test-order race: it resolved a save after scheduling React unmount but before waiting for unmount to commit. The test now waits for the visible unmounted state before delivering late callbacks. Its assertions and timeout are unchanged; all 30 panel checks and the final complete rerun pass. The failed logs are retained.

The initial sandboxed build could not download the existing Plus Jakarta Sans font. The normal production build with network access passes. No product font or PDF/report implementation was changed to work around an environment restriction.

## Files

Created: the forward migration; `tests/priority-billet-allocation.test.mjs`; this report and portable evidence under `docs/evidence/BUGS_MEGA_2026-10-20/R25/`.

Modified: `scripts/test-audit-migration-integration.mjs`, `tests/audit-migration-integration.test.mjs`, `sql/audit-deployment-preflight.sql`, `tests/billet-allocation-panel.test.mjs`, `BUGS-MEGA.md`, the R24 report and the hosted reconciliation report. The integration fixture now verifies 47 prepared function definitions and 13 trigger attachments. No application component or financial/PDF/report implementation is changed.

## Remaining acceptance

A00 remains open for complete historical migration lineage, real-login/Storage, independent-session contention and authenticated operator acceptance. The existing staging runner rejects execution because dedicated staging configuration is absent. The user delegated selection of the best isolated environment. The selected local Docker approach is blocked by inaccessible runtime socket files: startup first failed at `Docker/run/sailor-ingest.sock`, and after a recoverable runtime-directory move it failed at `docker-secrets-engine/engine.sock`. No local Supabase stack or staging pass was produced. The original runtime directory is preserved at `C:/Users/arnav/AppData/Local/Docker/run.pre-extrusionos-a00-20261020`; the fresh `Docker/run` directory remains. No Docker data-volume reset or paid Supabase branch was performed.

The interruption checkpoint, final command completion, branch state and remaining actions are recorded in [the checkpoint update](BUGS_MEGA_CHECKPOINT_2026-10-20.md). A fresh hosted check at 09:45:50 UTC / 15:15:50 IST still confirms ledger 86, the exact applied R25 body/ACLs, 10 orders, 48 billets and 13,711.728 kg.

The catalog reconstruction copies no business/auth rows and does not reproduce hosted extensions, real JWT issuance, Storage internals or independent sessions. Hosted SQL-role tests set transaction-local claims; they are not real signed-in browser journeys. No physical stock attestation, completed-package physical reversal, measured billet-mass adequacy certification or application deployment is claimed.

Pending manual checks require isolated staging: verify a normalized cast billet is allocated to the exact eligible profile; verify a completed dispatched profile receives no additional billet while another profile's work continues; repeat competing allocation/reallocation and order changes from separate signed-in sessions; and complete the quote/direct-order through production, dispatch, invoice, receipt and return journeys with the required role/tenant matrix.
