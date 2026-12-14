# 06 — Security and access matrix

Status of this pass: **repository-level checks only.** The role-by-role access matrix, RLS/grant review of the security-definer routines and portal field exposure have not yet been re-audited (see `16_CONTINUATION_CHECKPOINT.md`).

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
